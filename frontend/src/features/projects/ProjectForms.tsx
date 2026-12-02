import { useId, useState } from 'react'
import { useNavigate } from 'react-router'
import { askConfirm } from '@/components/ui/confirm'
import { Button } from '@/components/ui/Button'
import { Checkbox, Radio } from '@/components/ui/Checkbox'
import { Field } from '@/components/ui/Field'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Spinner } from '@/components/ui/Spinner'
import { Textarea } from '@/components/ui/Textarea'
import { useToast } from '@/components/ui/ToastContext'
import { useCurrentUser } from '@/features/auth/AuthContext'
import { FormModal } from '@/features/crm/CrmForms'
import { PersonChip, PersonChips } from '@/features/people/PersonChip'
import { useColleagues } from '@/features/people/colleagues'
import { ApiError } from '@/lib/api'
import {
  useCreateProject,
  useCreateTask,
  useDeleteTask,
  useProjects,
  useUpdateProject,
  useUpdateTask,
} from './api'
import {
  personName,
  PROJECT_DESCRIPTION_MAX,
  PROJECT_NAME_MAX,
  deleteTaskConfirm,
  projectAccessLabel,
  projectInput,
  projectPatch,
  TASK_NOTE_MAX,
  TASK_PRIORITIES,
  TASK_STAGES,
  TASK_TITLE_MAX,
  type Project,
  type Task,
  type TaskPriority,
  type TaskStage,
} from './types'

const errorText = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.message : fallback

const STAGE_OPTIONS = TASK_STAGES.map((s) => ({ value: s.key, label: s.label }))
const PRIORITY_OPTIONS = TASK_PRIORITIES.map((p) => ({ value: p.key, label: p.label }))

const ROLE_CHOICES: { value: Project['min_role']; label: string }[] = [
  { value: 'member', label: '전원' },
  { value: 'lead', label: '팀장 이상' },
  { value: 'exec', label: '임원만' },
]

/**
 * 프로젝트를 만들거나(`project` 없음) 이름·설명·열람 범위를 고친다. 만들면 그 보드로 간다.
 * 열람 범위(백엔드 README 85)는 만들 때는 누구나, 고칠 때는 `can_delete`(만든 사람·임원)만 바꾼다.
 */
export function ProjectFormModal({
  project: current,
  onClose,
}: {
  project?: Project
  onClose: () => void
}) {
  // 연 때의 값과 비교한다. 창이 열린 사이 다시 읽혀 바뀌어도(남이 범위를 고침) 손대지 않은 칸을
  // 옛 값으로 되돌려 보내지 않는다(`FolderAccessModal` 과 같다).
  const [project] = useState(current)
  const navigate = useNavigate()
  const toast = useToast()
  const create = useCreateProject()
  const update = useUpdateProject()
  const me = useCurrentUser()
  const { people, isPending: loadingPeople, isError: peopleFailed } = useColleagues()
  const [name, setName] = useState(project?.name ?? '')
  const [description, setDescription] = useState(project?.description ?? '')
  const [minRole, setMinRole] = useState(project?.min_role ?? 'member')
  const [pickedUsers, setPickedUsers] = useState(project?.allowed_users ?? [])
  const [pickedTeams, setPickedTeams] = useState(project?.allowed_teams ?? [])
  const [error, setError] = useState<string | null>(null)
  const radioName = useId()
  const canEditAccess = !project || project.can_delete

  // 팀 목록 API 는 없다. 명단(`/people`)의 소속에서 모으고 내 팀을 더한다(명단은 나를 빼고 준다).
  // ponytail: 활성 팀원이 없는 팀은 목록에 안 떠서 새로 지정할 수 없다. 팀 목록 API 가 생기면 그걸 쓴다.
  const teams = [
    ...new Map(
      [me.team, ...people.map((p) => p.team)].flatMap((t) => (t ? [[t.id, t] as const] : [])),
    ).values(),
  ].sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  // 명단에 없는 지정(나, 비활성 계정, 팀원이 없는 팀)도 보여서 풀 수 있게 한다. 연 때의 지정에서
  // 모아 두어, 풀었다가 다시 걸 수도 있다.
  const unlistedUsers = loadingPeople
    ? []
    : [...new Set([...(project?.allowed_users ?? []), ...pickedUsers])].filter(
        (id) => !people.some((p) => p.id === id),
      )
  const unlistedTeams = loadingPeople
    ? []
    : [...new Set([...(project?.allowed_teams ?? []), ...pickedTeams])].filter(
        (id) => !teams.some((t) => t.id === id),
      )
  const toggle = (id: string) => (prev: string[]) =>
    prev.includes(id) ? prev.filter((each) => each !== id) : [...prev, id]

  const submit = () => {
    setError(null)
    const fields = {
      name,
      description,
      min_role: minRole,
      allowed_users: pickedUsers,
      allowed_teams: pickedTeams,
    }
    const onError = (err: unknown) => setError(errorText(err, '저장하지 못했습니다.'))
    if (project) {
      const patch = projectPatch(project, fields)
      if (Object.keys(patch).length === 0) return onClose()
      update.mutate(
        { id: project.id, ...patch },
        {
          onSuccess: () => {
            toast.success('저장했습니다.')
            onClose()
          },
          onError,
        },
      )
      return
    }
    create.mutate(projectInput(fields), {
      onSuccess: (made) => {
        toast.success('프로젝트를 만들었습니다.')
        onClose()
        void navigate(`/projects/${made.id}`)
      },
      onError,
    })
  }

  return (
    <FormModal
      title={project ? '프로젝트 수정' : '새 프로젝트'}
      busy={create.isPending || update.isPending}
      error={error}
      submitLabel={project ? '저장' : '만들기'}
      canSubmit={name.trim().length > 0}
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label="이름" required>
        {(slot) => (
          <Input
            {...slot}
            value={name}
            maxLength={PROJECT_NAME_MAX}
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="설명">
        {(slot) => (
          <Textarea
            {...slot}
            rows={3}
            value={description}
            maxLength={PROJECT_DESCRIPTION_MAX}
            onChange={(e) => setDescription(e.target.value)}
          />
        )}
      </Field>
      {!canEditAccess ? (
        <p className="text-subtle text-xs">
          {projectAccessLabel(project) ?? '열람: 전원'}. 열람 범위는 만든 사람과 임원만 바꿉니다.
        </p>
      ) : (
        <>
          <fieldset className="flex flex-col gap-2.5">
            <legend className="text-fg mb-2 text-sm font-medium">열람 범위</legend>
            {ROLE_CHOICES.map((choice) => (
              <Radio
                key={choice.value}
                name={radioName}
                checked={minRole === choice.value}
                onChange={() => setMinRole(choice.value)}
                label={choice.label}
              />
            ))}
          </fieldset>
          {minRole === 'member' ? (
            <p className="text-subtle text-xs">
              전원이 보는 프로젝트라 팀·사람을 따로 지정하지 않습니다.
              {(pickedUsers.length > 0 || pickedTeams.length > 0) &&
                ' 저장하면 지정한 팀·사람이 빠집니다.'}
            </p>
          ) : loadingPeople ? (
            <Spinner />
          ) : peopleFailed ? (
            <p className="text-danger text-xs">사람 목록을 불러오지 못했습니다.</p>
          ) : (
            <>
              <fieldset className="flex flex-col gap-2">
                <legend className="text-fg mb-2 text-sm font-medium">추가로 볼 수 있는 팀</legend>
                {teams.map((team) => (
                  <Checkbox
                    key={team.id}
                    checked={pickedTeams.includes(team.id)}
                    onChange={() => setPickedTeams(toggle(team.id))}
                    label={team.name}
                  />
                ))}
                {unlistedTeams.map((id) => (
                  <Checkbox
                    key={id}
                    checked={pickedTeams.includes(id)}
                    onChange={() => setPickedTeams(toggle(id))}
                    label="명단에 없는 팀"
                  />
                ))}
              </fieldset>
              <div role="group" aria-labelledby={`${radioName}-people`}>
                <p id={`${radioName}-people`} className="text-fg mb-2 text-sm font-medium">
                  추가로 볼 수 있는 사람
                </p>
                <PersonChips
                  people={people}
                  picked={pickedUsers}
                  onToggle={(id) => setPickedUsers(toggle(id))}
                />
                {unlistedUsers.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {unlistedUsers.map((id) => (
                      <PersonChip
                        key={id}
                        person={{ id, name: id === me.id ? me.name : '명단에 없는 사람' }}
                        picked={pickedUsers.includes(id)}
                        onToggle={() => setPickedUsers(toggle(id))}
                      />
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
          <p className="text-subtle text-xs leading-relaxed">
            만든 사람과 임원은 범위와 상관없이 항상 봅니다
            {(!project || project.created_by.id === me.id) && '(임원만으로 걸어도 나는 봅니다)'}.
            범위는 만든 사람과 임원만 바꿀 수 있습니다.
          </p>
        </>
      )}
    </FormModal>
  )
}

/**
 * 업무를 등록하거나(`task` 없음) 고친다. 단계 선택이 늘 있어, 카드를 끌지 못하는 손가락 기기와
 * 키보드 사용자는 여기서 단계를 옮긴다(WCAG 2.5.7 의 끌기 대안).
 *
 * `projectId` 가 없으면 채팅 메시지에서 연 것이다. 프로젝트를 고르는 칸이 맨 위에 서고, 등록 뒤
 * 토스트의 보기로 그 보드에 간다.
 */
export function TaskFormModal({
  projectId: fixedProject,
  task,
  stage: presetStage = 'todo',
  draft,
  onClose,
}: {
  projectId?: string
  task?: Task
  stage?: TaskStage
  /** 새 업무의 제목·메모를 미리 채운다. */
  draft?: { title: string; note: string }
  onClose: () => void
}) {
  const navigate = useNavigate()
  const projects = useProjects()
  const [projectId, setProjectId] = useState(fixedProject ?? '')
  const toast = useToast()
  const me = useCurrentUser()
  const { people } = useColleagues()
  const staff = [{ id: me.id, name: me.name }, ...people]
  const create = useCreateTask(projectId)
  const update = useUpdateTask(projectId)
  const remove = useDeleteTask()
  const [title, setTitle] = useState(task?.title ?? draft?.title ?? '')
  const [stage, setStage] = useState<TaskStage>(task?.stage ?? presetStage)
  const [assignee, setAssignee] = useState(task?.assignee?.id ?? '')
  const [start, setStart] = useState(task?.start_date ?? '')
  const [due, setDue] = useState(task?.due_date ?? '')
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? 'normal')
  const [note, setNote] = useState(task?.note ?? draft?.note ?? '')
  const [error, setError] = useState<string | null>(null)

  const assigneeOptions = [
    { value: '', label: '지정 안 함' },
    ...staff.map((p) => ({ value: p.id, label: p.name })),
    // 퇴사한 기존 담당자도 목록에 남겨야 그대로 저장된다.
    ...(task?.assignee && !staff.some((p) => p.id === task.assignee?.id)
      ? [{ value: task.assignee.id, label: personName(task.assignee) }]
      : []),
  ]

  const done = (message: string) => () => {
    toast.success(message)
    onClose()
  }
  const onError = (err: unknown) => setError(errorText(err, '저장하지 못했습니다.'))

  const submit = () => {
    setError(null)
    const fields = {
      title: title.trim(),
      stage,
      assignee_id: assignee || null,
      start_date: start || null,
      due_date: due || null,
      priority,
      note: note.trim(),
    }
    if (start && due && start > due) return setError('시작일이 마감일보다 늦습니다.')
    if (!task) {
      const picked = projectId
      create.mutate(fields, {
        onSuccess: fixedProject
          ? done('업무를 등록했습니다.')
          : () => {
              toast.success('업무를 등록했습니다.', {
                action: { label: '보기', onClick: () => void navigate(`/projects/${picked}`) },
              })
              onClose()
            },
        onError,
      })
      return
    }
    // 바뀐 칸만 보낸다. 전부 보내면 담당자가 그사이 비활성 계정이 된 업무는 제목만 고쳐도
    // 서버가 담당자를 다시 검사해 거절한다.
    const original: typeof fields = {
      title: task.title,
      stage: task.stage,
      assignee_id: task.assignee?.id ?? null,
      start_date: task.start_date,
      due_date: task.due_date,
      priority: task.priority,
      note: task.note,
    }
    const changed = Object.fromEntries(
      Object.entries(fields).filter(([k, v]) => v !== original[k as keyof typeof fields]),
    ) as Partial<typeof fields>
    if (Object.keys(changed).length === 0) return onClose()
    update.mutate({ id: task.id, ...changed }, { onSuccess: done('저장했습니다.'), onError })
  }

  return (
    <FormModal
      title={task ? '업무 수정' : '업무 등록'}
      busy={create.isPending || update.isPending || remove.isPending}
      error={error}
      submitLabel={task ? '저장' : '등록'}
      canSubmit={title.trim().length > 0 && projectId.length > 0}
      onClose={onClose}
      onSubmit={submit}
    >
      {!fixedProject && (
        <Field label="프로젝트" required>
          {(slot) => (
            <Select
              {...slot}
              value={projectId}
              autoFocus
              options={[
                {
                  value: '',
                  label: projects.isPending
                    ? '불러오는 중'
                    : projects.isError
                      ? '프로젝트를 불러오지 못했습니다'
                      : projects.data?.items.length
                        ? '프로젝트 선택'
                        : '협업 공간에 프로젝트가 없습니다',
                },
                ...(projects.data?.items ?? []).map((p) => ({ value: p.id, label: p.name })),
              ]}
              onChange={(e) => setProjectId(e.target.value)}
            />
          )}
        </Field>
      )}
      <Field label="제목" required>
        {(slot) => (
          <Input
            {...slot}
            value={title}
            maxLength={TASK_TITLE_MAX}
            // 채팅에서 열면 제목은 채워져 있고 먼저 할 일은 프로젝트 고르기다.
            autoFocus={!!fixedProject}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="단계">
          {(slot) => (
            <Select
              {...slot}
              value={stage}
              options={STAGE_OPTIONS}
              onChange={(e) => setStage(e.target.value as TaskStage)}
            />
          )}
        </Field>
        <Field label="담당자">
          {(slot) => (
            <Select
              {...slot}
              value={assignee}
              options={assigneeOptions}
              onChange={(e) => setAssignee(e.target.value)}
            />
          )}
        </Field>
        <Field label="시작일">
          {(slot) => (
            <Input
              {...slot}
              type="date"
              value={start}
              max={due || undefined}
              onChange={(e) => setStart(e.target.value)}
            />
          )}
        </Field>
        <Field label="마감일">
          {(slot) => (
            <Input
              {...slot}
              type="date"
              value={due}
              min={start || undefined}
              onChange={(e) => setDue(e.target.value)}
            />
          )}
        </Field>
        <Field label="중요도">
          {(slot) => (
            <Select
              {...slot}
              value={priority}
              options={PRIORITY_OPTIONS}
              onChange={(e) => setPriority(e.target.value as TaskPriority)}
            />
          )}
        </Field>
      </div>
      <Field label="메모">
        {(slot) => (
          <Textarea
            {...slot}
            rows={4}
            value={note}
            maxLength={TASK_NOTE_MAX}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
      {task && (
        <Button
          // 폼 안이라 종류를 안 적으면 제출 버튼이 된다.
          type="button"
          variant="ghost"
          size="sm"
          className="text-danger"
          onClick={async () => {
            if (!(await askConfirm(deleteTaskConfirm(task)))) return
            remove.mutate(task.id, {
              onSuccess: done('업무를 삭제했습니다.'),
              onError: (err) => setError(errorText(err, '삭제하지 못했습니다.')),
            })
          }}
        >
          업무 삭제
        </Button>
      )}
    </FormModal>
  )
}
