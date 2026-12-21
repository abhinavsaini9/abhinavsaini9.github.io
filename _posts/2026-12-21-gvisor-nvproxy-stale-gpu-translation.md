---
layout: blog
title: "When a Failed GPU Map Remained Live: An NVProxy Sandbox Escape"
description: "Research notes on a stale NVIDIA GPU translation, page reuse across RM and UVM, and the resulting host-memory read in a gVisor challenge."
permalink: /preview/nvproxy-eb60a72dc57e/
unlisted: true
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


The challenge probe in `w250.c` kept the driver status separate from the `ioctl` return value. It then read the candidate address through the copy engine, even when the map status was nonzero. These selected lines show the check without the channel setup or later allocation steps:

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
