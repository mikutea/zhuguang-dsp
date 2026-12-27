import { useEffect, useMemo, useRef } from 'react'
import { ArrowDownToLine } from 'lucide-react'
import type { AddonSnapshot } from '../../shared/contracts.js'
import { clientRecipe, type ClientRecipe } from '../../shared/preflight.js'
import { Banner, Button, Loading, Sheet } from './ui.js'
import { preflightDocument } from './preflightDocument.js'
import { mountPreflight } from './preflightRuntime.js'
import runtime from './preflightRuntime.js?raw'
import form from './preflightForm.html?raw'
import css from './preflight.css?inline'
import './preflight.css'

function downloadTool(recipe: ClientRecipe, demo: boolean) {
  const html = preflightDocument(recipe, demo, { form, css, runtime })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
  link.download = '逐光-好友入服体检.html'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

function LocalCheck({ recipe }: { recipe: ClientRecipe }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current!
    // Only static, first-party form markup is inserted. Local values are rendered as text.
    root.innerHTML = form
    mountPreflight(root, recipe)
    return () => root.replaceChildren()
  }, [recipe])
  return <div className="pf-check" ref={ref} />
}

export function Preflight({
  snapshot,
  game,
  loading,
  demo,
  close,
  review
}: {
  snapshot: AddonSnapshot
  game: string | null
  loading: boolean
  demo: boolean
  close: () => void
  review: () => void
}) {
  const recipe = useMemo(() => clientRecipe(snapshot, game), [snapshot, game])
  return (
    <Sheet wide title="好友入服体检" close={close}>
      {loading ? (
        <Loading />
      ) : !recipe ? (
        <Banner kind="warn">
          当前客户端清单尚未核实，暂时无法比对或下载。{' '}
          <button type="button" className="text-link" onClick={review}>
            核对模组
          </button>
        </Banner>
      ) : (
        <>
          <div className="pf-share">
            <p>把这个 HTML 文件发给好友，双击即可离线体检。游戏或模组更新后请重新下载。</p>
            <Button icon={ArrowDownToLine} onClick={() => downloadTool(recipe, demo)}>
              下载离线体检工具
            </Button>
          </div>
          <LocalCheck recipe={recipe} />
        </>
      )}
    </Sheet>
  )
}
