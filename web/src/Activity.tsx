import { useState } from 'react'
import { ChevronRight, Clock3 } from 'lucide-react'
import type { Activity as History, Job } from '../../shared/contracts.js'
import { isActive, jobState, stamp } from './format.js'
import { useData } from './data.js'
import {
  Empty,
  Fault,
  Filter,
  Heading,
  IconButton,
  Loading,
  Pager,
  Panel,
  Select,
  Status,
  type PageProps
} from './ui.js'

const origin = { admin: '管理员', timer: '定时任务', recovery: '自动恢复' }
export default function Activity({ revision, tick, showJob }: PageProps) {
  const [q, setQ] = useState(''),
    [state, filter] = useState(''),
    [page, setPage] = useState(0)
  const history = useData<History>('activity', revision, tick)
  const list =
    history.data?.jobs.filter(
      j =>
        (!state || j.state === state) &&
        (j.label + j.message + j.id + origin[j.origin]).toLowerCase().includes(q.trim().toLowerCase())
    ) ?? []
  const current = Math.min(page, Math.max(0, Math.ceil(list.length / 12) - 1))
  const duration = (j: Job) =>
    j.finishedAt
      ? Math.max(0.1, (Date.parse(j.finishedAt) - Date.parse(j.createdAt)) / 1000).toFixed(1) + ' 秒'
      : '—'
  return (
    <Panel>
      <Heading title="任务历史" />
      <div className="filters">
        <Filter
          placeholder="搜索操作、结果或任务编号"
          text={q}
          change={v => {
            setQ(v)
            setPage(0)
          }}
        />
        <Select
          label="任务状态"
          value={state}
          onChange={e => {
            filter(e.target.value)
            setPage(0)
          }}
        >
          <option value="">全部状态</option>
          {Object.entries(jobState).map(([k, v]) => (
            <option value={k} key={k}>
              {v}
            </option>
          ))}
        </Select>
      </div>
      {history.error ? (
        <Fault error={history.error} retry={history.refetch} />
      ) : !history.data ? (
        <Loading />
      ) : !list.length ? (
        <Empty>没有匹配的任务</Empty>
      ) : (
        <table className="records">
          <thead>
            <tr>
              <th>操作</th>
              <th>来源</th>
              <th>提交时间</th>
              <th>用时</th>
              <th>结果</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.slice(current * 12, current * 12 + 12).map(j => (
              <tr key={j.id}>
                <td>
                  <button className="item-name" onClick={() => showJob(j)}>
                    <Clock3 />
                    {j.label}
                  </button>
                </td>
                <td data-label="来源">{origin[j.origin]}</td>
                <td data-label="提交时间">{stamp(j.createdAt, true)}</td>
                <td data-label="用时">{duration(j)}</td>
                <td data-label="结果">
                  <Status text={jobState[j.state]} good={j.state === 'succeeded'} muted={isActive(j)} />
                </td>
                <td className="actions">
                  <IconButton
                    icon={ChevronRight}
                    label={'查看' + j.label + '详情'}
                    onClick={() => showJob(j)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pager page={current} size={12} total={list.length} change={setPage} />
      <p className="panel-foot secondary small">显示最近 500 条任务。点击操作名称查看执行步骤和结果。</p>
    </Panel>
  )
}
