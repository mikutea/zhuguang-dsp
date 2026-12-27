import crew from './orbit-crew.webp'
import { useLayoutEffect, useRef } from 'react'
import { industrialPlanet } from './industrialPlanet.js'
import { colonyClock } from './factoryLine.js'
import './dock.css'

function Transport({ route }: { route: string }) {
  return (
    <g className={'cargo-hop ' + route}>
      <g className="cargo-body" strokeLinejoin="round">
        <g className="ion-burn" fill="url(#drive)">
          <path d="M-22-6L-91-5L-22-1ZM-25 1L-86 3L-25 6Z" />
        </g>
        <path d="M-27-5L-22-9L14-8L28-2L27 4L15 8L-22 8L-27 4Z" fill="#16233d" stroke="#0b1c38" />
        <path d="M-24-6L-16-10L12-9L27-2L15 0H-24Z" fill="url(#hull-paint)" />
        <path d="M-24 0L16 0L27-2V3L14 6H-22Z" fill="#557297" />
        <path d="M-14-8H4L8-3H-15Z" fill="#778bb0" />
        <path d="M-9-8V-3M-3-8V-3M-15 0V6M10 0V6" stroke="#1a2d4b" strokeWidth="1.6" />
        <path d="M11-6L20-3H12Z" fill="#14324b" />
        <path d="M-16-9L12-8L26-2" stroke="#fff8da" strokeWidth="1.2" />
        <path d="M-10 2H5M18 2H23" stroke="#ffbf59" strokeWidth="2" />
        <path d="M-26-6V-2M-26 1V5" stroke="#9fffff" strokeWidth="4" className="ion-burn" />
      </g>
    </g>
  )
}

// The screen and the portal already own clocks. A mounted planet subscribes
// to its own deck so that it lives through pauses, resizes and focus changes.
export function DeckLights() {
  const anchor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = anchor.current!
    const planet = industrialPlanet(host)
    colonyClock.set(host, planet.draw)
    return () => {
      colonyClock.delete(host)
      planet.dispose()
    }
  }, [])
  return (
    <>
      <div className="orbital-field" aria-hidden="true">
        <div className="colony" ref={anchor} />
        <svg
          className="assembly-lights"
          viewBox="0 0 1254 1254"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <linearGradient id="hull-paint">
              <stop stopColor="#aac0dd" />
              <stop offset=".68" stopColor="#fff" />
              <stop offset="1" stopColor="#ffd78b" />
            </linearGradient>
            <linearGradient id="drive">
              <stop stopColor="#3a69ff" stopOpacity="0" />
              <stop offset=".8" stopColor="#629fff" />
              <stop offset="1" stopColor="#efffff" />
            </linearGradient>
          </defs>
          <Transport route="arrival" />
          <Transport route="departure" />
          <Transport route="transfer" />
        </svg>
      </div>
      <div className="crew-plane">
        <div className="watch">
          {/* Continue the sill along its tangent beyond the left edge of the plate. */}
          <svg className="sill-return" viewBox="0 0 1536 1024" fill="none" aria-hidden="true" focusable="false">
            <defs>
              <linearGradient id="ledge" x1="0" y1="0" x2=".06" y2="1">
                <stop stopColor="#1b243a" />
                <stop offset=".35" stopColor="#23304f" />
                <stop offset=".52" stopColor="#30516e" />
                <stop offset=".59" stopColor="#438ba0" />
                <stop offset=".68" stopColor="#3a5375" />
                <stop offset="1" stopColor="#5c4e69" />
              </linearGradient>
              <linearGradient id="ledge-shade">
                <stop stopColor="#040c22" stopOpacity="0" />
                <stop offset="1" stopColor="#060d22" stopOpacity=".92" />
              </linearGradient>
            </defs>
            <path d="M-920 1170Q-460 935 66 763V1210H-920Z" fill="#161f37" />
            <path d="M-920 1181Q-460 946 66 774" stroke="#b37d6a" strokeWidth="21" />
            <path d="M-920 1172Q-460 937 66 765" stroke="#ffe397" strokeWidth="3" />
            <path d="M-920 1191Q-460 956 66 784" stroke="#ffdc92" strokeWidth="4" />
            <path d="M-920 1210Q-460 975 66 803" stroke="#e99f69" strokeWidth="3" />
            <path d="M-920 1224Q-460 989 66 817" stroke="#373248" strokeWidth="23" />
            <path d="M-920 1247Q-460 1012 66 840" stroke="#090e23" strokeWidth="9" />
            <path d="M1529 472L2130 424V1120H1529Z" fill="url(#ledge)" />
            <path d="M1529 477L2130 429" stroke="#b98c8c" strokeWidth="9" />
            <path d="M1529 479L2130 431" stroke="#ffda9b" strokeWidth="3" />
            <path d="M1529 492L2130 444" stroke="#463d50" strokeWidth="11" />
            <path d="M1529 501L2130 453" stroke="#101929" strokeWidth="5" />
            <path d="M1529 532L1572 528M1740 513L1858 503" stroke="#adfeff" strokeWidth="6" />
            <path d="M1529 807L2130 770" stroke="#193448" strokeWidth="7" />
            <path d="M1529 801L2130 764" stroke="#b4fcff" strokeWidth="3" />
            <path d="M1529 472L2130 424V1120H1529Z" fill="url(#ledge-shade)" />
          </svg>
          <img className="voyage-vista" alt="" draggable={false} fetchPriority="high" src={crew} />
          <canvas className="plant-line" aria-hidden="true" />
          <svg className="crew-lights" viewBox="0 0 1536 1024" fill="none" aria-hidden="true" focusable="false">
            <g className="flight-locks" strokeLinecap="round">
              <path stroke="#ffd5a6" strokeWidth="2" d="M973 312 C908 399 803 258 792 394" />
              <path stroke="#e8a1a7" strokeWidth="3" d="M943 365 C859 456 765 325 748 456" />
              <path stroke="#ffddb5" strokeWidth="1.8" d="M879 418 C814 459 736 390 766 502" />
            </g>
          </svg>
        </div>
      </div>
    </>
  )
}

export function ConstructionDeck() {
  return (
    <>
      <div className="deep-field" />
      <div className="outer-giant" />
      <div className="assembly-plane">
        <svg className="view-bay" viewBox="0 0 500 1000" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id="window-metal" x1="0" y1="0" x2=".55" y2="1">
              <stop stopColor="#0c132c" />
              <stop offset=".38" stopColor="#585173" />
              <stop offset=".61" stopColor="#243967" />
              <stop offset=".88" stopColor="#091428" />
            </linearGradient>
          </defs>
          <path d="M95 -50 C420 68 522 448 389 962H600V-50Z" fill="#080f23" />
          <g fill="none">
            <path d="M112 -50 C437 68 539 448 406 962" stroke="url(#window-metal)" strokeWidth="27" />
            <path d="M95 -50 C420 68 522 448 389 962" stroke="#f4c590" strokeWidth="2.3" />
            <path d="M88 -50 C413 68 515 448 382 962" stroke="#ffdac1" strokeOpacity=".46" />
            <path d="M136 -50 C461 68 563 448 430 962" stroke="#284970" strokeWidth="5" />
            <path d="M136 -50 C461 68 563 448 430 962" stroke="#a2eeff" strokeWidth="4" strokeDasharray="59 201 9 5 9 174" className="window-light" />
            <path d="M160 -50 C485 68 587 448 454 962" stroke="#17263e" strokeWidth="22" />
          </g>
        </svg>
        <DeckLights />
      </div>
    </>
  )
}
