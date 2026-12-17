const toggle = document.querySelector('#theme')
const moon = toggle.innerHTML
function theme(dark) {
  document.documentElement.classList.toggle('dark', dark)
  toggle.setAttribute('aria-label', 'Switch to ' + (dark ? 'light' : 'dark') + ' mode')
  toggle.innerHTML = dark ? '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/></svg>' : moon
}
try { theme(localStorage.mode === 'dark') } catch {}
toggle.onclick = () => {
  const dark = !document.documentElement.classList.contains('dark')
  theme(dark)
  try { localStorage.mode = dark ? 'dark' : 'light' } catch {}
}

if (document.querySelector("#chip")) {
// Project a square circuit board into an isometric view.
const project = 'matrix(.866 .5 -.866 .5 0 0)'
const square = (r,fill,rad=8) =>
  `<rect x="${-r}" y="${-r}" width="${2*r}" height="${2*r}" rx="${rad}" fill="${fill}"/>`
function sides(draw) {
  return [0,90,180,270].map((angle,i)=>`<g transform="rotate(${angle})">${draw(i)}</g>`).join('')
}
function plate(r,y,d,face,edge,detail='') {
  let layers=''
  for(let z=d;z>=0;z--){
    layers+=`<g transform="translate(0 ${y+z}) ${project}" stroke-width="${z===0||z===d?1.3:.25}">${square(r,z?edge:face)}${z?'':detail}</g>`
  }
  return layers
}
const traces = sides(i=>{
  let paths=''
  for(let j=-5;j<=5;j++){
    const x=j*13, bend=108+Math.abs(j)*6, end=183+((j+5+i*2)%4)*14
    const dx=j*6
    const path=`M${x} 75V${bend}l${dx} ${Math.abs(dx)}V${end}`
    paths+=`<path d="${path}" stroke="var(--wire)"/><circle cx="${x+dx}" cy="${end}" r="3.2" fill="${j%3?'var(--plate)':'var(--blue)'}"/>`
    if(j%3===0) paths+=`<path d="${path}" class="pulse" stroke-width="3" style="animation-delay:${j*.6+i}s"/>`
  }
  return paths
})
const pins = sides(()=>Array.from({length:17},(_,i)=>
  `<path d="M${i*9-72} 80v17" stroke-width="4"/>`).join(''))
const contacts = sides(()=>Array.from({length:19},(_,i)=>
  `<circle cx="${i*10-90}" cy="101" r="2.2"/>`).join(''))
document.querySelector('#chip').innerHTML = `
<defs>
  <linearGradient id="die" x2="1" y2="1"><stop stop-color="#628dff"/><stop offset=".6" stop-color="#315ef5"/><stop offset="1" stop-color="#153dd3"/></linearGradient>
  <radialGradient id="shade"><stop stop-color="#315eff" stop-opacity=".27"/><stop offset="1" stop-color="#315eff" stop-opacity="0"/></radialGradient>
</defs>
<ellipse cy="92" rx="225" ry="121" fill="url(#shade)" stroke="none"/>
<g transform="translate(0 38) ${project}">${traces}</g>
${plate(111,55,8,'var(--plate)','var(--wire)',contacts+square(90,'none'))}
<path d="M-182 56V-44M182 56V-44M0 162V46M0-53V-162" stroke-dasharray="3 5"/>
${plate(108,9,6,'var(--plate)','var(--wire)',pins+square(80,'url(#die)'))}
<g class="float">
${plate(104,-40,8,'var(--plate)','var(--wire)',pins+square(82,'none'))}
${plate(76,-64,15,'url(#die)','#2348c5','<g stroke="#adc8ff">'+square(69,'none')+'</g>')}
<g transform="translate(0 -65) ${project}" stroke="white" stroke-width="7"><path d="M-30-21l21 21-21 21M4 21h28"/></g>
</g>`
}
