import { describe, expect, it } from 'vitest'
import { findAccount, patchAccount } from './adminDb'
import { MOCK_TEAMS, MOCK_USERS } from './db'
import {
  createProject,
  listProjects,
  updateProject,
  createTask,
  deleteProject,
  getProject,
  listTasks,
  updateTask,
} from './projectsDb'

const staff = MOCK_USERS.find((u) => u.id === 'u-4')!
const other = MOCK_USERS.find((u) => u.id === 'u-5')!
const exec = MOCK_USERS.find((u) => u.id === 'u-11')!
const devMember = MOCK_USERS.find((u) => u.id === 'u-1')!
const OPEN = { min_role: 'member' as const, allowed_users: [], allowed_teams: [] }

/** 실패(`{error}`)면 던지고, 성공 쪽 타입으로 좁혀 돌려준다. */
const ok = <R extends object>(result: R): Exclude<R, { error: string }> => {
  if ('error' in result) throw new Error(String(result.error))
  return result as Exclude<R, { error: string }>
}

describe('projectsDb', () => {
  it('단계를 완료로 옮기면 프로젝트의 완료 수가 따라 오른다', () => {
    const project = ok(createProject(staff, { name: '  테스트  ', description: '', ...OPEN }))
    expect(project.name).toBe('테스트')
    const task = ok(createTask(staff, project.id, { title: '할 것' }))
    expect(task.stage).toBe('todo')
    expect(ok(getProject(staff, project.id))).toMatchObject({ task_count: 1, done_count: 0 })

    ok(updateTask(staff, task.id, { stage: 'done' }))
    expect(ok(getProject(staff, project.id))).toMatchObject({ task_count: 1, done_count: 1 })
  })

  it('빈 제목·없는 단계·틀린 날짜·없는 담당자는 422 다', () => {
    const project = ok(createProject(staff, { name: '검증', description: '', ...OPEN }))
    expect(createTask(staff, project.id, { title: '   ' })).toMatchObject({ status: 422 })
    const task = ok(createTask(staff, project.id, { title: '업무' }))
    expect(updateTask(staff, task.id, { stage: 'nope' as never })).toMatchObject({ status: 422 })
    expect(updateTask(staff, task.id, { due_date: '2026-13-40' })).toMatchObject({ status: 422 })
    expect(updateTask(staff, task.id, { assignee_id: 'u-없음' })).toMatchObject({ status: 422 })
    // 담당자·마감은 null 로 비울 수 있다.
    ok(updateTask(staff, task.id, { assignee_id: other.id, due_date: '2026-10-31' }))
    expect(ok(updateTask(staff, task.id, { assignee_id: null, due_date: null }))).toMatchObject({
      assignee: null,
      due_date: null,
    })
  })

  it('시작일이 마감일보다 늦으면 한쪽만 고쳐도 422 다', () => {
    const project = ok(createProject(staff, { name: '일정', description: '', ...OPEN }))
    expect(
      createTask(staff, project.id, {
        title: '거꾸로',
        start_date: '2026-11-02',
        due_date: '2026-11-01',
      }),
    ).toMatchObject({ status: 422 })
    const task = ok(
      createTask(staff, project.id, {
        title: '업무',
        start_date: '2026-11-01',
        due_date: '2026-11-05',
      }),
    )
    expect(updateTask(staff, task.id, { start_date: '2026-11-06' })).toMatchObject({ status: 422 })
    expect(updateTask(staff, task.id, { due_date: '2026-10-31' })).toMatchObject({ status: 422 })
    // 같은 날은 하루짜리 업무다.
    expect(ok(updateTask(staff, task.id, { start_date: '2026-11-05' })).start_date).toBe(
      '2026-11-05',
    )
  })

  it('담당자가 비활성이 돼도 담당자를 안 건드리는 수정은 된다', () => {
    const project = ok(createProject(staff, { name: '비활성', description: '', ...OPEN }))
    const task = ok(createTask(staff, project.id, { title: '업무', assignee_id: other.id }))
    const account = findAccount(other.id)!
    patchAccount(account, { active: false })
    try {
      const kept = ok(updateTask(staff, task.id, { title: '고친 제목', stage: 'doing' }))
      expect(kept.assignee?.id).toBe(other.id)
      expect(updateTask(staff, task.id, { assignee_id: other.id })).toMatchObject({ status: 422 })
    } finally {
      patchAccount(account, { active: true })
    }
  })

  it('프로젝트는 만든 사람과 임원만 지우고, 딸린 업무도 같이 사라진다', () => {
    const project = ok(createProject(staff, { name: '지울 것', description: '', ...OPEN }))
    ok(createTask(staff, project.id, { title: '딸린 업무' }))
    expect(ok(getProject(other, project.id)).can_delete).toBe(false)
    expect(deleteProject(other, project.id)).toMatchObject({ status: 403 })
    expect(ok(getProject(exec, project.id)).can_delete).toBe(true)

    ok(deleteProject(exec, project.id))
    expect(getProject(staff, project.id)).toMatchObject({ status: 404 })
    expect(listTasks(staff, project.id)).toMatchObject({ status: 404 })
  })

  it('열람 범위: 등급·만든 사람·지정한 사람·지정한 팀만 보고, 못 보면 목록에서 빠지고 404 다', () => {
    // 임원 + 개발팀 + 지정한 한 사람(other). 만든 사람은 staff(사원, 인프라 유치팀).
    const project = ok(
      createProject(staff, {
        name: '제한',
        description: '',
        min_role: 'exec',
        allowed_users: [other.id],
        allowed_teams: [MOCK_TEAMS.dev.id],
      }),
    )
    const task = ok(createTask(staff, project.id, { title: '업무' }))
    const outsider = MOCK_USERS.find((u) => u.id === 'u-7')!
    for (const user of [staff, other, exec, devMember]) {
      expect(listProjects(user).some((p) => p.id === project.id)).toBe(true)
    }
    expect(listProjects(outsider).some((p) => p.id === project.id)).toBe(false)
    expect(getProject(outsider, project.id)).toMatchObject({ status: 404, code: 'NOT_FOUND' })
    expect(listTasks(outsider, project.id)).toMatchObject({ status: 404 })
    expect(updateTask(outsider, task.id, { stage: 'done' })).toMatchObject({ status: 404 })
    expect(deleteProject(outsider, project.id)).toMatchObject({ status: 404 })
  })

  it('열람 범위는 만든 사람·임원만 바꾸고, 범위 칸을 실은 남의 요청은 이름 변경째 403 이다', () => {
    const project = ok(createProject(staff, { name: '범위', description: '', ...OPEN }))
    expect(updateProject(other, project.id, { name: '바꿈', min_role: 'member' })).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    })
    expect(ok(getProject(other, project.id)).name).toBe('범위')
    // 범위 칸이 없으면 누구나 이름을 고친다.
    expect(ok(updateProject(other, project.id, { name: '바꿈' })).name).toBe('바꿈')
    expect(ok(updateProject(exec, project.id, { min_role: 'lead' })).min_role).toBe('lead')
    expect(getProject(other, project.id)).toMatchObject({ status: 404 })
  })

  it('없는 사람·팀, null, 없는 등급은 422 다', () => {
    const base = { name: '검증', description: '', ...OPEN }
    expect(createProject(staff, { ...base, allowed_users: ['u-없음'] })).toMatchObject({
      status: 422,
      code: 'VALIDATION',
    })
    expect(createProject(staff, { ...base, allowed_teams: ['team-없음'] })).toMatchObject({
      status: 422,
    })
    expect(createProject(staff, { ...base, allowed_users: null as never })).toMatchObject({
      status: 422,
    })
    expect(createProject(staff, { ...base, min_role: 'boss' as never })).toMatchObject({
      status: 422,
    })
  })
})
