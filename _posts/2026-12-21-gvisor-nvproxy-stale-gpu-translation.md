---
social_image: /assets/nvproxy-social-card.png
layout: blog
title: "When a Failed GPU Map Remained Live: An NVProxy Sandbox Escape"
description: "Research notes on a stale NVIDIA GPU translation, page reuse across RM and UVM, and the resulting host-memory read in a gVisor challenge."
permalink: /blogs/nvproxy-stale-gpu-translation/
unlisted: false
---

> In a gVisor challenge, an NVIDIA mapping request returned an error while the GPU retained access. This article traces the observed failure, the source-level checks, and the resulting memory-read primitive.

**In this article**

- [Summary](#summary)
- [Prerequisites](#prerequisites)
- [Source code analysis](#source-analysis)
- [Triggering the bug](#trigger)
- [Exploitation primitives](#primitives)

## 1. Summary
{: #summary }

In the HackTron NVProxy challenge, I worked inside a gVisor sandbox with access to a Tesla T4 through NVIDIA's GPU interface. The protected target was a host file that the sandboxed user could not open. The interesting path was through the GPU: a mapping operation reported failure, yet the device retained a translation to the mapped memory.

That observation became a host-memory disclosure through three interacting conditions:

1. An RM mapping left a usable translation after returning an error.
2. Pages released from that mapping were later reused by UVM for GPU page tables.
3. UVM accepted external virtual ranges without establishing that the supplied address belonged to the caller's CPU address space.

Together, these conditions let an old GPU virtual address reach a page table used by a new allocation. The GPU eventually read host physical memory through a modified translation.

I confirmed a read of protected host data in the challenge environment. I did not test a host-memory write or host code execution. The complete exploit and the challenge flag are omitted.

## 2. Prerequisites
{: #prerequisites }

### gVisor and nvproxy

gVisor handles a container's system calls in its sentry. For GPU workloads, nvproxy forwards an allowed set of NVIDIA requests to the host driver. This matters because the device can access memory by DMA after the driver has established a translation. A CPU filesystem permission check does not mediate that device read.

The allowed surface included RM operations on `/dev/nvidiactl` and `/dev/nvidia0`, plus UVM operations on `/dev/nvidia-uvm`. During reconnaissance, I ruled out two previously identified paths because their relevant interfaces were unavailable through this nvproxy configuration. The research therefore concentrated on operations the sandbox could actually reach.

### Two memory managers, one device

The Resource Manager, or RM, owns memory objects, GPU virtual address spaces, channels, and the DMA map and unmap requests. Unified Virtual Memory, or UVM, manages ranges used by CUDA workloads and creates the page tables the GPU walks. Both components rely on the lifetime of physical pages being correct. If an old translation still points to a page after RM frees it, a later UVM allocation can give that page a new purpose while the device still has a route to it.

A GPU channel was necessary to observe the device's view of memory. It supplied a way to read a GPU virtual address after a driver call reported failure. The important test was the read itself, since a return code cannot prove that the device's translation state was rolled back.

## 3. Source code analysis for the bug
{: #source-analysis }

### The RM failure path, observed from outside

The relevant request is `NV_ESC_RM_MAP_MEMORY_DMA`, represented by `NVOS46` in the NVIDIA headers. Its status said `NV_ERR_INVALID_ARGUMENT`, but a device read through the requested virtual range returned a marker from the mapped object. An unmap reported success without removing that access.

The challenge probe kept the driver status separate from the `ioctl` return value. It then read the candidate address through the copy engine, even when the map status was nonzero. These selected lines show the check without the channel setup or later allocation steps:

```c
int fe = map57(ctlfd, sh.client, sh.dev, hVBig, hT, 0, SLOT,
               0x00008020, &dc, &fs);
if (fs != 0) {
    VA_B = cand;
    break;
}
```

```c
n = emit_copy(words, VA_B, dst_va, 4);
int r1 = submit_stream(1, words, n, 0x51);
printf("W250 5. read VA_B: rel=%d dst0=%08x\n", r1, dstp[0]);
```

Here, `fe` is the system-call result and `fs` is the driver status. The copy-engine read is the decisive check: it asks what the GPU can still reach after the driver reports failure. The marker in the output below had been written through a separate, successful mapping of the same object.

A short excerpt from the research log captures the contradiction:

```text
> failing map: e=0 st=0000001f
> read VA_B: dst0=11110000
> unmap VA_B: st=00000000
> read VA_B: dst0=11110000
```

The RM implementation examined in this research was a closed binary, so I cannot identify an exact internal line that installs the translation. The observed state is consistent with a late failure after installation and an incomplete rollback. The surviving device access, including after unmap, is the measured fact.

### What the UVM source checks

The open UVM source gives a clearer view of external range creation. In `uvm_map_external.c`, `uvm_create_external_range()` validates the supplied base and length, then creates an external range:

```c
if (uvm_api_range_invalid_4k(params->base, params->length))
    return NV_ERR_INVALID_ADDRESS;

status = uvm_va_range_create_external(va_space, mm,
                                      params->base, params->length,
                                      &external_range);
```

The helper in `uvm_api.h` enforces alignment, nonzero values, and overflow bounds. Those are useful validity checks. In the inspected path, I found no check that the address represents CPU memory owned by the calling process. A second UVM operation can associate a caller-supplied memory object with that registered range.

The supplied address is a GPU virtual-range label, not a pointer that directly names host kernel memory. Its role in this chain is to make a chosen GPU range valid in UVM's bookkeeping. That distinction mattered in later testing because a forged translation was ineffective when UVM treated the containing range as unmapped.

### The lifetime error across RM and UVM

A failed RM map left translations pointing to pages of the original object. Freeing that object returned its pages to the driver's allocator. UVM later reused some of those pages as page-table storage. The old GPU virtual address could still reach their new contents.

The immediate bug is the surviving translation. Page reuse turns it into a stronger primitive. The allocator's decision to reuse a freed page is ordinary behavior unless another component still allows the device to access it.

## 4. Triggering the bug
{: #trigger }

The trigger was not obvious from the API result. The mapping request failed, and the unmap succeeded. Looking only at those statuses would suggest a clean failure. I instead compared the GPU's reads before and after each state change, using distinct marker values in the test objects.

The sequence established three observations. First, the GPU read the original marker through a virtual range whose map request had failed. Second, it read that marker after an unmap. Third, after the original object was freed and another allocation took its place, the same virtual range reflected the newly allocated memory. Those reads demonstrated both a stale translation and page reuse. They did not reveal the driver's exact internal failure point.

This is the general failure mode: cleanup recorded at the API level did not match the translation the device could still use. Testing only return values or CPU mappings would have missed it.

## 5. Exploitation steps for primitives
{: #primitives }

### Primitive 1: a stale GPU virtual address

The failed map produced a virtual window that continued to resolve to pages from the original object. After the object was freed, the address became a dangling reference. At this stage, the window showed page reuse but did not yet provide a useful view of host memory.

### Primitive 2: access to a live page table

The research notes show that, under allocator pressure, UVM page-table pages appeared among the physical pages reachable through that stale window. A page table is valuable because it controls how the GPU translates later virtual addresses. The decisive point was establishing that the page was live and that the GPU would actually consult it. A change visible in memory alone would not be enough.

A controlled alias test supplied that evidence. After a page-table entry was changed, a device access through the corresponding virtual range reached the test allocation. The test separated a real translation effect from a coincidental write to an unused page.

### Primitive 3: host-memory read

With a writable live page table, a GPU access could be directed to a selected physical page. The research encountered two important limits. UVM's fault handling interfered when the range was not fully mapped, and cached GPU translations could continue to point to an earlier page after a table update. The working demonstration accounted for those conditions and recovered data from protected host memory. I am leaving out the scanner, page-table encoding, allocation recipe, and target contents.

The demonstrated impact is host-memory disclosure from a sandboxed process with no Linux capabilities. A write path may be possible from the same underlying control, but it was outside this challenge result and remains unverified here.

### What I would fix and test

The RM failure path should undo any installed translation and invalidate device-side cached state before reporting failure. External-range creation should enforce the intended ownership rules for addresses supplied by a client. Physical pages must not be reassigned while an old device translation can still reach them.

A regression test should deliberately fail the mapping after partial setup, then check the GPU's access before and after unmap and page reuse. The device's observed access is the result that matters. A test that only checks the error code would pass while this bug remained.

The lesson from this challenge is a narrow one with broad consequences: a failed mapping call can still change what a DMA-capable device can read. The state after failure deserves the same scrutiny as the successful path.

### Research material

The research took place in a HackTron challenge container running under gVisor with a Tesla T4 exposed through nvproxy. The host used NVIDIA driver 580.126.09 and CUDA 13.0. The sandboxed user had no Linux capabilities and could not open the protected host file. I built the exploit chain from captured NVIDIA requests, small RM and UVM probes, copy-engine marker reads, CUDA tests, and device logs. I checked the observed behavior against NVIDIA's SDK headers and open GPU kernel module source, along with gVisor's nvproxy forwarding rules. The RM mapping implementation was closed source, so its internal failure point remains an inference. The confirmed impact and measurements in this article apply to the challenge environment; I did not test other driver versions or configurations.
