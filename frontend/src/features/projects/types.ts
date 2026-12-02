import type { ConfirmOptions } from '@/components/ui/confirm'
import { MIN_ROLE_LABEL } from '@/features/docs/tree'
import type { Schema } from '@/types'

/** 협업 공간(프로젝트 칸반보드)의 타입. 모양은 서버 계약에서 끌어오고, 화면 라벨과 길이 상한만 여기 둔다. */

export type Person = Schema<'app__routers__projects__Person'>

/** 지운 계정은 서버가 이름을 빈 문자열로 준다. */
export const personName = (person: Person) => person.name || '알 수 없음'

// ponytail: 단계는 모든 프로젝트가 같은 네 칸이다. 프로젝트마다 열을 따로 두는 것은
// 팀이 다른 흐름을 실제로 요구할 때 붙인다(그때 단계가 프로젝트의 자식 목록이 된다).
export const TASK_STAGES = [
  { key: 'todo', label: '할 일' },
  { key: 'doing', label: '진행 중' },
  { key: 'review', label: '검토' },
  { key: 'done', label: '완료' },
] as const

export type TaskStage = (typeof TASK_STAGES)[number]['key']

export const TASK_PRIORITIES = [
  { key: 'high', label: '높음' },
  { key: 'normal', label: '보통' },
  { key: 'low', label: '낮음' },
] as const

export type TaskPriority = (typeof TASK_PRIORITIES)[number]['key']

export const PROJECT_NAME_MAX = 80
export const PROJECT_DESCRIPTION_MAX = 500
export const TASK_TITLE_MAX = 120
export const TASK_NOTE_MAX = 2000

/** `can_delete` 는 만든 사람과 임원에게만 참이다. 판정은 서버가 한다. */
export type Project = Schema<'ProjectOut'>

/** 프로젝트를 지우기 전 확인 문구. 보드 머리줄과 목록 카드 메뉴가 같이 쓴다. */
export const deleteProjectConfirm = (project: Project): ConfirmOptions => ({
  title: `"${project.name}" 프로젝트를 삭제할까요?`,
  description: `업무 ${project.task_count}개도 같이 삭제됩니다. 되돌릴 수 없습니다.`,
  confirmLabel: '삭제',
  danger: true,
})

/** `start_date`·`due_date` 는 `YYYY-MM-DD`. 시작일이 없으면 일정 탭 막대는 마감일 하루짜리다(`timeline.ts`). */
export type Task = Schema<'TaskOut'>

/** 업무를 지우기 전 확인 문구. 업무 창과 보드 카드 메뉴가 같이 쓴다. */
export const deleteTaskConfirm = (task: Task): ConfirmOptions => ({
  title: `"${task.title}" 업무를 삭제할까요?`,
  description: '되돌릴 수 없습니다.',
  confirmLabel: '삭제',
  danger: true,
})

// 서버는 이름·제목 말고는 기본값을 채워 주지만, 화면은 늘 전부 보낸다.
export type ProjectInput = Required<Schema<'ProjectIn'>>
export type TaskInput = Required<Schema<'TaskIn'>>

type Access = Pick<ProjectInput, 'min_role' | 'allowed_users' | 'allowed_teams'>

/**
 * 프로젝트 열람 범위(백엔드 README 85)의 한 줄 설명. 등급이 전원이면 `null`(제한 없음).
 * 목록·보드의 자물쇠와 고칠 수 없는 사람이 보는 수정 창이 같이 쓴다.
 */
export function projectAccessLabel(project: Access): string | null {
  if (project.min_role === 'member') return null
  const teams = project.allowed_teams.length
  const people = project.allowed_users.length
  const extra = [teams && `팀 ${teams}`, people && `사람 ${people}`].filter(Boolean).join(' · ')
  return `열람: ${MIN_ROLE_LABEL[project.min_role]}${extra ? ` + 지정한 ${extra}` : ''}`
}

const sorted = (ids: string[]) => [...new Set(ids)].sort()

/**
 * 폼에서 보낼 값. 등급이 전원이면 팀·사람 지정은 뜻이 없어 비운다(폴더 `folderAccessChange` 와 같은
 * 규칙). 지정은 전체 교체라 화면 명단에 없는 사람·팀도 실려 와야 지워지지 않는다.
 */
export function projectInput(fields: ProjectInput): ProjectInput {
  const open = fields.min_role === 'member'
  return {
    name: fields.name.trim(),
    description: fields.description.trim(),
    min_role: fields.min_role,
    allowed_users: open ? [] : sorted(fields.allowed_users),
    allowed_teams: open ? [] : sorted(fields.allowed_teams),
  }
}

/**
 * 고치기에서 서버에 보낼 칸만. 열람 범위 칸은 넘겨야(`can_delete` 인 사람) 비교한다. 바꿀 수 없는
 * 사람이 범위 칸을 실으면 값이 같아도 403 이라 이름만 고치는 저장이 통째로 거절된다.
 */
export function projectPatch(
  project: Project,
  fields: Pick<ProjectInput, 'name' | 'description'> & Partial<Access>,
): Partial<ProjectInput> {
  const patch: Partial<ProjectInput> = {}
  const name = fields.name.trim()
  const description = fields.description.trim()
  if (name !== project.name) patch.name = name
  if (description !== project.description) patch.description = description
  if (fields.min_role === undefined) return patch
  const next = projectInput({
    name,
    description,
    min_role: fields.min_role,
    allowed_users: fields.allowed_users ?? project.allowed_users,
    allowed_teams: fields.allowed_teams ?? project.allowed_teams,
  })
  if (next.min_role !== project.min_role) patch.min_role = next.min_role
  if (next.allowed_users.join() !== sorted(project.allowed_users).join()) {
    patch.allowed_users = next.allowed_users
  }
  if (next.allowed_teams.join() !== sorted(project.allowed_teams).join()) {
    patch.allowed_teams = next.allowed_teams
  }
  return patch
}
