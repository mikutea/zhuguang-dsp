// The lens, envelope and guide reuse the four-point star from the 逐光 mark.
const shapes = {
  invite: <>
    <path d="M4 11 16 3l12 8v15H4z" opacity=".2"/>
    <path d="M4 11 16 3l12 8v15H4zM4 11l7.8 5.5M28 11l-7.8 5.5M4 26l8-7m16 7-8-7" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round"/>
    <path d="m16 8 1.9 5.7L23 16l-5.1 1.8L16 23l-2-5.2L9 16l5-2.3z"/>
  </>,
  guide: <>
    <path d="M3 6q7-2 13 2 6-4 13-2v19q-7-2-13 2-6-4-13-2z" opacity=".17"/>
    <path d="M3 6q7-2 13 2 6-4 13-2v19q-7-2-13 2-6-4-13-2zM16 8v19" stroke="currentColor" fill="none" strokeWidth="1.8"/>
    <path d="m10 9 1.2 4.4L15 15l-3.8 1.2L10 21l-1.5-4.8L5 15l3.5-1.6zM20 10l6-1v2l-6 1zm0 5 6-1v2l-6 1zm0 5 4-.6v1.8l-4 .8z"/>
  </>,
  search: <>
    <circle cx="13" cy="13" r="10" fill="none" stroke="currentColor" strokeWidth="2"/>
    <path d="m19 21 2-2 9 7-4 4zM13 5l2 6 5 2-5 1.7-2 6-1.9-6L6 13l5.1-2z"/>
  </>,
  share: <>
    <path d="M3 25q2-12 15-15V4l11 10-11 10v-7q-9 0-15 8Z"/>
    <path d="m7 4 1 3 3 1-3 1-1 3-1-3-3-1 3-1z" opacity=".8"/>
  </>,
  pause: <path d="m8 6 6-1v21l-6 1zm10 0 6-1v21l-6 1Z"/>,
  play: <path d="M8 4 27 16 8 28z"/>,
  download: <>
    <path d="m13 3 6 1v10h5l-8 8-8-8h5V3Z"/>
    <path d="M4 19v5l3 3h18l3-3v-5" stroke="currentColor" strokeWidth="2" fill="none"/>
  </>,
  next: <path d="M1 6 16 15 31 6 16 20zm6 12 9 5 9-5-9 10zM16 1l1.4 4.8L22 7l-4.6 1.4L16 13l-1.4-4.6L10 7l4.6-1.2z"/>,
  view: <>
    <path d="M1 16Q16-3 31 16 16 35 1 16Z" stroke="currentColor" fill="none" strokeWidth="2"/>
    <path d="M16 8l2.1 5.9L24 16l-5.9 2.1L16 24l-2.1-5.9L8 16l5.9-2.1z"/>
  </>,
  windows: <path d="M3 6.5 14 5v10H3zm13-1.8L29 3v12H16zM3 17h11v10L3 25.5zm13 0h13v12l-13-1.7z"/>,
  menu: <path d="M4 7h24l-2 2H4zm0 8h22v2H4zm0 8h24l-2 2H4Z"/>
}

export function Glyph({ name }: { name: keyof typeof shapes }) {
  return <svg className="portal-glyph" aria-hidden="true" focusable="false" viewBox="0 0 32 32" fill="currentColor">{shapes[name]}</svg>
}

export function InvitationIcon() { return <Glyph name="invite"/> }

// Text has a solid foreground even in browsers with partial text-mask support.
// The orbit and the guide star are decorative, separate from the lettering.
export function Headline() {
  return <h1 className="plant-title">
    <span className="brush">共赴星海</span>
    <svg className="title-orbit" aria-hidden="true" viewBox="0 0 560 180" fill="currentColor">
      <path d="M130 82C-182 232 271 147 488 95 227 153-136 201 130 82Z"/>
      <path d="M10 154Q48 177 254 140 64 181 10 154ZM374 32Q617-31 517 55 609-24 374 32Z" opacity=".8"/>
      <path className="guide-star" d="M509 1 513 17 531 22 513 25 509 46 504 25 485 22 504 17Z"/>
      <path d="M534 30 536 36 542 38 536 40 534 46 532 40 526 38 532 36ZM56 111 58 119 67 121 58 123 56 131 54 123 46 121 54 119Z"/>
      <circle cx="20" cy="122" r="2"/><circle cx="478" cy="128" r="2.2"/>
    </svg>
    <strong>戴森球计划<i aria-hidden="true"/>逐光联机服务器</strong>
  </h1>
}

// The shape scales with its label. Fine trim retains its weight on narrow screens.
export function Frame() {
  return <svg className="action-frame" viewBox="0 0 240 64" preserveAspectRatio="none" aria-hidden="true" fill="none">
    <path d="M1 32 19 8V4H221V8L239 32 221 56V60H19V56Z" stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke"/>
    <path d="M9 32 25 9H215L231 32 215 55H25Z" stroke="currentColor" opacity=".52" vectorEffect="non-scaling-stroke"/>
    <path fill="currentColor" d="m16 23 2 7 6 2-6 2-2 7-2-7-6-2 6-2zm208 0 2 7 6 2-6 2-2 7-2-7-6-2 6-2z"/>
    <path d="M36 4h59M145 4h59M36 60h59M145 60h59" stroke="currentColor" strokeWidth="2.5" opacity=".6"/>
  </svg>
}
