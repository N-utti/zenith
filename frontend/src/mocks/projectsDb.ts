import {
  PROJECT_DESCRIPTION_MAX,
  PROJECT_NAME_MAX,
  TASK_NOTE_MAX,
  TASK_PRIORITIES,
  TASK_STAGES,
  TASK_TITLE_MAX,
  type Person,
  type Project,
  type ProjectInput,
  type Task,
  type TaskInput,
} from '@/features/projects/types'
import { toISODate } from '@/lib/datetime'
import { ROLE_RANK, type User } from '@/types'
import { findAccount } from './adminDb'
import { MOCK_TEAM_LIST, MOCK_TEAMS } from './db'

/** 실패는 결재·CRM 목과 같은 모양이다. 핸들러가 그대로 응답으로 바꾼다. */
type Failure = { error: string; status: number; code: string }

const fail = (status: number, code: string, error: string): Failure => ({ error, status, code })
const notFound = (what: string) => fail(404, 'NOT_FOUND', `${what} 찾을 수 없습니다.`)
const invalid = (error: string) => fail(422, 'VALIDATION', error)

interface ProjectRow {
  id: string
  name: string
  description: string
  created_by: string
  created_at: string
  min_role: Project['min_role']
  allowed_users: string[]
  allowed_teams: string[]
}

type TaskRow = Omit<Task, 'assignee'> & { assignee_id: string | null }

const DAY = 86_400_000
const day = (offset: number) => toISODate(new Date(Date.now() + offset * DAY))
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()

const PROJECTS: ProjectRow[] = [
  {
    id: 'pj-1',
    name: '제니스 파일럿 도입',
    description: '전 직원 계정 발급부터 기존 자료 이관까지.',
    created_by: 'u-5',
    created_at: ago(20),
    min_role: 'member',
    allowed_users: [],
    allowed_teams: [],
  },
  {
    id: 'pj-2',
    name: '사무실 이전',
    description: '',
    created_by: 'u-4',
    created_at: ago(6),
    min_role: 'member',
    allowed_users: [],
    allowed_teams: [],
  },
  {
    // 열람 범위가 걸린 프로젝트(자물쇠). 임원과 개발팀이 본다.
    id: 'pj-3',
    name: '보안 점검',
    description: '내부 점검 결과와 후속 조치.',
    created_by: 'u-11',
    created_at: ago(2),
    min_role: 'exec',
    allowed_users: [],
    allowed_teams: [MOCK_TEAMS.dev.id],
  },
]

const seed = (
  id: string,
  project_id: string,
  title: string,
  stage: Task['stage'],
  assignee_id: string | null,
  start: number | null,
  due: number | null,
  priority: Task['priority'] = 'normal',
): TaskRow => ({
  id,
  project_id,
  title,
  stage,
  assignee_id,
  start_date: start === null ? null : day(start),
  due_date: due === null ? null : day(due),
  priority,
  note: '',
  created_at: ago(5),
})

const TASKS: TaskRow[] = [
  seed('tk-1', 'pj-1', '계정 일괄 발급', 'done', 'u-5', -12, -7),
  seed('tk-2', 'pj-1', '팀별 사용 교육 일정 잡기', 'doing', 'u-4', -2, 3, 'high'),
  seed('tk-3', 'pj-1', '공유 폴더 자료 이관', 'review', 'u-5', -6, -1, 'high'),
  seed('tk-4', 'pj-1', '결재 서식 점검', 'todo', null, 7, 14),
  seed('tk-5', 'pj-1', '사용 설문 만들기', 'todo', 'u-4', null, null, 'low'),
  seed('tk-6', 'pj-2', '이사 업체 견적 받기', 'doing', 'u-4', -3, 2),
  seed('tk-7', 'pj-2', '인터넷 회선 이전 신청', 'todo', null, null, 9),
]

let serial = 100
const nextId = (prefix: string) => `${prefix}-${++serial}`

const person = (id: string): Person => ({ id, name: findAccount(id)?.name ?? '' })

const canChangeAccess = (row: ProjectRow, user: User) =>
  row.created_by === user.id || user.role === 'exec'

/**
 * 서버와 같은 열람 판정(백엔드 README 85): 등급이 기준 이상, 만든 사람, 지정한 사람, 내 팀이 지정됨.
 * 팀은 계정의 지금 소속을 본다(팀을 옮기면 바로 따라 바뀐다).
 */
function canSeeProject(row: ProjectRow, user: User): boolean {
  // 계정이 있으면 그 소속 그대로(팀 없음 null 포함). 세션의 팀으로 내려가지 않는다.
  const account = findAccount(user.id)
  const teamId = account ? account.team_id : (user.team?.id ?? null)
  return (
    ROLE_RANK[user.role] >= ROLE_RANK[row.min_role] ||
    row.created_by === user.id ||
    row.allowed_users.includes(user.id) ||
    (teamId !== null && row.allowed_teams.includes(teamId))
  )
}

/** 못 보는 프로젝트는 없는 것과 같은 404 다(존재를 새게 하지 않는다). */
const visibleRow = (user: User, id: string) => {
  const row = PROJECTS.find((p) => p.id === id)
  return row && canSeeProject(row, user) ? row : undefined
}

function toProject(row: ProjectRow, user: User): Project {
  const tasks = TASKS.filter((t) => t.project_id === row.id)
  return {
    ...row,
    created_by: person(row.created_by),
    task_count: tasks.length,
    done_count: tasks.filter((t) => t.stage === 'done').length,
    can_delete: canChangeAccess(row, user),
    allowed_users: [...row.allowed_users],
    allowed_teams: [...row.allowed_teams],
  }
}

function toTask({ assignee_id, ...row }: TaskRow): Task {
  return { ...row, assignee: assignee_id ? person(assignee_id) : null }
}

const isDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))

/** 넘어온 칸만 본다. 통과하면 다듬은 값을, 아니면 실패를 돌려준다. */
function cleanProject(input: Partial<ProjectInput>): Partial<ProjectInput> | Failure {
  const out: Partial<ProjectInput> = {}
  if (input.name !== undefined) {
    const name = String(input.name).trim()
    if (!name) return invalid('프로젝트 이름을 적어 주세요.')
    if (name.length > PROJECT_NAME_MAX) {
      return invalid(`프로젝트 이름은 ${PROJECT_NAME_MAX}자까지입니다.`)
    }
    out.name = name
  }
  if (input.description !== undefined) {
    const description = String(input.description).trim()
    if (description.length > PROJECT_DESCRIPTION_MAX) {
      return invalid(`설명은 ${PROJECT_DESCRIPTION_MAX}자까지입니다.`)
    }
    out.description = description
  }
  if (input.min_role !== undefined) {
    if (!(['member', 'lead', 'exec'] as unknown[]).includes(input.min_role)) {
      return invalid('없는 등급입니다.')
    }
    out.min_role = input.min_role
  }
  for (const key of ['allowed_users', 'allowed_teams'] as const) {
    const ids: unknown = input[key]
    if (ids === undefined) continue
    if (!Array.isArray(ids) || ids.length > ACCESS_MAX) {
      return invalid(`지정은 ${ACCESS_MAX}개까지 목록으로 보냅니다.`)
    }
    const exists =
      key === 'allowed_users'
        ? (id: unknown) => !!findAccount(String(id))
        : (id: unknown) => MOCK_TEAM_LIST.some((t) => t.id === id)
    if (!ids.every(exists)) {
      return invalid(key === 'allowed_users' ? '없는 사람입니다.' : '없는 팀입니다.')
    }
    out[key] = [...new Set(ids.map(String))]
  }
  return out
}

const ACCESS_MAX = 200

function cleanTask(input: Partial<TaskInput>): Partial<TaskInput> | Failure {
  const out: Partial<TaskInput> = {}
  if (input.title !== undefined) {
    const title = String(input.title).trim()
    if (!title) return invalid('업무 제목을 적어 주세요.')
    if (title.length > TASK_TITLE_MAX) return invalid(`업무 제목은 ${TASK_TITLE_MAX}자까지입니다.`)
    out.title = title
  }
  if (input.stage !== undefined) {
    if (!TASK_STAGES.some((s) => s.key === input.stage)) return invalid('없는 단계입니다.')
    out.stage = input.stage
  }
  if (input.priority !== undefined) {
    if (!TASK_PRIORITIES.some((p) => p.key === input.priority)) return invalid('없는 중요도입니다.')
    out.priority = input.priority
  }
  if (input.assignee_id !== undefined) {
    if (input.assignee_id !== null) {
      const account = findAccount(String(input.assignee_id))
      if (!account || !account.active) return invalid('담당자로 지정할 수 없는 사람입니다.')
    }
    out.assignee_id = input.assignee_id
  }
  if (input.start_date !== undefined) {
    if (input.start_date !== null && !isDate(String(input.start_date))) {
      return invalid('시작일이 올바르지 않습니다.')
    }
    out.start_date = input.start_date
  }
  if (input.due_date !== undefined) {
    if (input.due_date !== null && !isDate(String(input.due_date))) {
      return invalid('마감일이 올바르지 않습니다.')
    }
    out.due_date = input.due_date
  }
  if (input.note !== undefined) {
    const note = String(input.note).trim()
    if (note.length > TASK_NOTE_MAX) return invalid(`메모는 ${TASK_NOTE_MAX}자까지입니다.`)
    out.note = note
  }
  return out
}

/** 최근에 만든 것이 위. 볼 수 있는 것만 준다. */
export function listProjects(user: User): Project[] {
  return PROJECTS.filter((row) => canSeeProject(row, user))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((row) => toProject(row, user))
}

export function getProject(user: User, id: string): Project | Failure {
  const row = visibleRow(user, id)
  return row ? toProject(row, user) : notFound('프로젝트를')
}

export function createProject(user: User, input: ProjectInput): Project | Failure {
  const clean = cleanProject({
    ...input,
    name: input.name ?? '',
    description: input.description ?? '',
  })
  if ('error' in clean) return clean
  const row: ProjectRow = {
    id: nextId('pj'),
    name: clean.name!,
    description: clean.description!,
    created_by: user.id,
    created_at: new Date().toISOString(),
    min_role: clean.min_role ?? 'member',
    allowed_users: clean.allowed_users ?? [],
    allowed_teams: clean.allowed_teams ?? [],
  }
  PROJECTS.push(row)
  return toProject(row, user)
}

export function updateProject(
  user: User,
  id: string,
  patch: Partial<ProjectInput>,
): Project | Failure {
  const row = visibleRow(user, id)
  if (!row) return notFound('프로젝트를')
  const touchesAccess =
    patch.min_role !== undefined ||
    patch.allowed_users !== undefined ||
    patch.allowed_teams !== undefined
  // 바꿀 수 없는 사람이 범위 칸을 실으면 값이 같아도 403 이고, 같은 요청의 이름 변경도 버린다.
  if (touchesAccess && !canChangeAccess(row, user)) {
    return fail(403, 'FORBIDDEN', '만든 사람과 임원만 열람 범위를 바꿀 수 있습니다.')
  }
  const clean = cleanProject(patch)
  if ('error' in clean) return clean
  Object.assign(row, clean)
  return toProject(row, user)
}

/** 만든 사람과 임원만. 딸린 업무도 같이 지운다. */
export function deleteProject(user: User, id: string): { ok: true } | Failure {
  const index = PROJECTS.findIndex((p) => p.id === id)
  if (index < 0 || !canSeeProject(PROJECTS[index], user)) return notFound('프로젝트를')
  if (!canChangeAccess(PROJECTS[index], user)) {
    return fail(403, 'FORBIDDEN', '만든 사람과 임원만 지울 수 있습니다.')
  }
  PROJECTS.splice(index, 1)
  for (let i = TASKS.length - 1; i >= 0; i--) {
    if (TASKS[i].project_id === id) TASKS.splice(i, 1)
  }
  return { ok: true }
}

export function listTasks(user: User, projectId: string): Task[] | Failure {
  if (!visibleRow(user, projectId)) return notFound('프로젝트를')
  return TASKS.filter((t) => t.project_id === projectId).map(toTask)
}

export function createTask(
  user: User,
  projectId: string,
  input: Partial<TaskInput>,
): Task | Failure {
  if (!visibleRow(user, projectId)) return notFound('프로젝트를')
  const clean = cleanTask({ ...input, title: input.title ?? '' })
  if ('error' in clean) return clean
  const row: TaskRow = {
    id: nextId('tk'),
    project_id: projectId,
    title: clean.title!,
    stage: clean.stage ?? 'todo',
    assignee_id: clean.assignee_id ?? null,
    start_date: clean.start_date ?? null,
    due_date: clean.due_date ?? null,
    priority: clean.priority ?? 'normal',
    note: clean.note ?? '',
    created_at: new Date().toISOString(),
  }
  if (reversed(row)) return reversedFailure
  TASKS.push(row)
  return toTask(row)
}

/** 시작일·마감일 중 한쪽만 고쳐도 남은 쪽과 비교한다. */
const reversed = (row: Pick<TaskRow, 'start_date' | 'due_date'>) =>
  !!row.start_date && !!row.due_date && row.start_date > row.due_date
const reversedFailure = invalid('시작일이 마감일보다 늦습니다.')

/** 못 보는 프로젝트의 업무도 404 다. */
const visibleTask = (user: User, id: string) => {
  const row = TASKS.find((t) => t.id === id)
  return row && visibleRow(user, row.project_id) ? row : undefined
}

export function updateTask(user: User, id: string, patch: Partial<TaskInput>): Task | Failure {
  const row = visibleTask(user, id)
  if (!row) return notFound('업무를')
  const clean = cleanTask(patch)
  if ('error' in clean) return clean
  if (reversed({ ...row, ...clean })) return reversedFailure
  Object.assign(row, clean)
  return toTask(row)
}

export function deleteTask(user: User, id: string): { ok: true } | Failure {
  const row = visibleTask(user, id)
  if (!row) return notFound('업무를')
  TASKS.splice(TASKS.indexOf(row), 1)
  return { ok: true }
}
