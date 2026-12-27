import { locks, scarf, mantle } from './wind.js'

type G = CanvasRenderingContext2D
const tau = 2 * Math.PI
const ease = (u:number) => u*u*(3-2*u)
const smiles = [2.13, 6.61, 6.99, 12.32, 16.03, 20.81, 24.42]
const glances = [.87, 5.28, 10.13, 14.96, 18.55, 18.98, 23.71]

function blink(t:number, pink:boolean) {
  const now = t % (pink ? 27.8 : 26.2)
  for (const start of pink ? smiles : glances) {
    const d = now - start
    if (d < 0 || d > .255) continue
    if (d < .083) return ease(d/.083)
    if (d < .127) return 1
    return ease(1-(d-.127)/.128)
  }
  return 0
}

function sparkle(g:G, x:number, y:number, size:number, alpha:number) {
  g.save()
  g.translate(x,y)
  g.globalAlpha = alpha
  const glow=g.createRadialGradient(0,0,0,0,0,size)
  glow.addColorStop(0,'#ffffff')
  glow.addColorStop(.17,'#fff1c099')
  glow.addColorStop(1,'#ffcc7000')
  g.fillStyle=glow
  g.fillRect(-size,-size,2*size,2*size)
  g.fillStyle='#fff7e7'
  g.beginPath()
  g.moveTo(-size,0)
  g.quadraticCurveTo(0,0,0,-size*1.3)
  g.quadraticCurveTo(0,0,size,0)
  g.quadraticCurveTo(0,0,0,size*1.3)
  g.quadraticCurveTo(0,0,-size,0)
  g.fill()
  g.restore()
}

// In artwork coordinates, the opening between the lids reveals the original
// iris. Upper lashes travel farther and faster than the lower lid.
type Lid = {
  from: [number,number]; to: [number,number]
  apex: number; low: number; closed: number
  mask: string; weight: number; reverse?: boolean
}
const eyes: Lid[][] = [
  [
    {from:[269,225],to:[332,215],apex:-23,low:14,closed:9,weight:4.8,
      mask:'M257 209Q277 192 314 201L343 214Q316 231 274 235Z'},
    {from:[191,248],to:[221,235],apex:-17,low:5,closed:3,weight:3.2,reverse:true,
      mask:'M184 245Q203 219 220 231L221 236Q208 249 192 253Z'}
  ],[
    {from:[375,335],to:[471,312],apex:-45,low:54,closed:27,weight:9,
      mask:'M357 328Q371 284 403 286L439 278L468 287L474 295L494 301L477 317Q465 358 396 357L369 343Z'},
    {from:[216,397],to:[290,391],apex:-53,low:42,closed:22,weight:7,reverse:true,
      mask:'M205 390L211 381Q226 342 273 362Q298 371 292 401Q253 444 225 414L208 406Z'}
  ]
]

function shutter(g:G, lid:Lid, amount:number, pink:boolean) {
  if (amount <= .002) return
  const [x0,y0] = lid.from, [x1,y1] = lid.to
  const cx = (x0+x1)/2, cy=(y0+y1)/2
  const edge=cy+lid.apex*(1-amount)+lid.closed*amount
  const base=cy+lid.low*(1-amount)+lid.closed*amount
  const wing = lid.weight
  g.save()
  g.globalAlpha = Math.min(1,amount*5)
  const skin = g.createLinearGradient(cx,cy+lid.apex*.68,cx,cy+lid.low*.68)
  skin.addColorStop(0,pink?'#f8b6a9':'#e9a98b')
  skin.addColorStop(.58,pink?'#ffcab9':'#f6bc99')
  skin.addColorStop(1,pink?'#f7b1a5':'#eab192')
  const cover = new Path2D(lid.mask)
  if (amount < .998) {
    cover.moveTo(x0,y0)
    cover.quadraticCurveTo(cx,edge,x1,y1)
    cover.quadraticCurveTo(cx,base,x0,y0)
    cover.closePath()
  }
  g.fillStyle=skin
  g.fill(cover,'evenodd')
  g.fillStyle=pink?'#44212f':'#40212a'
  g.beginPath()
  g.moveTo(x0,y0)
  g.quadraticCurveTo(cx,edge-wing*1.42,x1,y1)
  if (!lid.reverse) g.lineTo(x1+wing*1.8,y1-wing*.82)
  g.quadraticCurveTo(cx,edge+wing*.38,x0,y0)
  if (lid.reverse) g.lineTo(x0-wing*1.8,y0-wing*.55)
  g.fill()
  // Short tapered lashes at the temporal corner.
  if (pink) for (const p of [.08,.17,.24]) {
    const u=lid.reverse?p:1-p, v=1-u
    const x=x0*v+x1*u, y=y0*v*v+2*edge*v*u+y1*u*u
    const sign=lid.reverse?-1:1
    g.beginPath()
    g.moveTo(x,y-wing*.4)
    g.lineTo(x+sign*wing*1.32,y-wing*.84 + amount*wing*1.35)
    g.lineTo(x-sign*wing*.45,y)
    g.fill()
  }
  g.restore()
}

function surface(el:HTMLElement, selector:string, width:number, height:number,
                 left:number, top:number, span:number, tall:number) {
  const canvas=el.querySelector<HTMLCanvasElement>(selector)!
  const g=canvas.getContext('2d')
  function fit() {
    const dpr=Math.min(2,window.devicePixelRatio || 1)
    const scale=Math.min(1.15,Math.max(.28,el.offsetWidth*dpr/width))
    canvas.width=Math.round(width*span*scale)
    canvas.height=Math.round(height*tall*scale)
    g?.setTransform(canvas.width/(width*span),0,0,canvas.height/(height*tall),
                    -left*canvas.width/span,-top*canvas.height/tall)
  }
  function clear() {
    g?.clearRect(width*left-1,height*top-1,width*span+2,height*tall+2)
    return g
  }
  return { fit, clear }
}

function pilot(el:HTMLDivElement,pink:boolean) {
  const w=pink?1122:1086, h=pink?1402:1448
  const face=surface(el,'.face-art',w,h,0,-.06,1.16,.66)
  const cloth=pink?surface(el,'.mantle',w,h,.5,.25,1.8,.87):surface(el,'.silk',w,h,.5,-.14,1.18,.86)
  const coat=el.querySelector<HTMLElement>('.uniform')!
  const phase=pink ? 0 : 1.69
  return {
    fit(){ face.fit(); cloth.fit() },
    draw(t:number, look:number) {
      const a=t*tau/(pink ? 4.2 : 5.35)+phase
      const breath=Math.sin(a) + .15*Math.sin(a*2-.58)
      const turn=.38*Math.sin(.94*t+phase)+.19*breath+look*.46
      el.style.transform='translate3d(var(--crew-x),var(--crew-y),0) translate3d('+(look*(pink?-5:3)).toFixed(2)+'px,'+(-.43*breath).toFixed(3)+'%,0) rotate('+turn.toFixed(3)+'deg)'
      coat.style.transform='translateY('+(-.42*breath).toFixed(3)+'%)'
      const g=face.clear()
      const clothG=cloth.clear()
      if (clothG) {
        if (pink) mantle(clothG,t)
        else scarf(clothG,t)
      }
      if (!g) return
      const close=blink(t,pink)
      for (const lid of eyes[+pink]) shutter(g,lid,close,pink)
      const glint=.53+.4*Math.sin(a*.95)
      if (pink) {
        sparkle(g,652,204,36,.7*Math.pow(glint,4))
        sparkle(g,591,492,20,.6*glint)
        sparkle(g,405,324,6,.7*glint*(1-close))
        sparkle(g,257,391,4,.54*glint*(1-close))
      } else {
        sparkle(g,606,486,24,.6*Math.pow(glint,3))
        sparkle(g,293,214,3,.55*glint*(1-close))
      }
      locks(g,t,pink)
    }
  }
}

export function travelers(layer:HTMLDivElement) {
  const pilots = [pilot(layer.querySelector('.orion')!,false),pilot(layer.querySelector('.sakura')!,true)]
  return {
    fit(){ for (const p of pilots) p.fit() },
    draw(t:number,x:number){ for (const p of pilots) p.draw(t,x) }
  }
}
