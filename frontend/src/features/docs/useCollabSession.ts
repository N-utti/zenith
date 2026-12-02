import { useEffect, useState } from 'react'
import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { WebsocketProvider } from 'y-websocket'
import { toastApi } from '@/components/ui/ToastContext'
import { api } from '@/lib/api'
import { reloadMe } from '@/features/auth/queries'
import { queryClient } from '@/lib/queryClient'
import { wsUrl } from '@/lib/serverOrigin'
import { docKeys } from './api'
import {
  COLLAB_SCHEMA,
  docCacheName,
  docCacheUsable,
  hasDocCache,
  legacyDocCacheName,
  LIST_TIMEOUT_MS,
} from './localCache'

export interface CollabSession {
  doc: Y.Doc
  provider: WebsocketProvider
  /** 이 문서를 처음 여는지. 초안을 심을지 판단하는 데 쓴다. */
  isEmpty: boolean
  /**
   * 오프라인 편집이 브라우저 사본에 남는지. 앞사람 사본을 못 지운 세션은 사본 없이 열어(`localCache`)
   * 편집이 이 화면의 메모리에만 있다. 세션을 열 때 정해지고, 나중에 바뀌지 않는다.
   */
  persistent: boolean
}

/**
 * 릴레이는 백엔드의 /api/yjs/{docId} 다(04 §4.2). 신원은 핸드셰이크에 실리는 세션 쿠키가 말하고
 * `?token=` 은 없다(11 §7.5). MSW 모드에서는 vite 가 개발용 릴레이(:1234)로 넘겨준다(vite.config.ts).
 * 데스크탑 셸에서만 사내 서버 주소가 앞에 붙는다.
 */
function relayUrl(): string {
  return wsUrl('/api/yjs')
}

/**
 * 릴레이에 붙는 연결의 공통 옵션. 스키마 번호(`COLLAB_SCHEMA`, localCache.ts)를 싣고 BroadcastChannel 은 끈다.
 * 같은 브라우저의 새로 고치지 않은 옛 탭은 서버가 4426 으로 닫아도 BroadcastChannel 로 이어져, 새 탭이 받은
 * 칩을 지우고 그 삭제를 새 탭을 거쳐 서버로 보낸다. 탭끼리도 릴레이를 거쳐 맞춘다.
 */
const RELAY_PARAMS = { params: { schema: String(COLLAB_SCHEMA) }, disableBc: true }
/** 서버가 낮은 스키마 번호를 거절할 때 닫는 코드. */
const OLD_SCHEMA = 4426
const OLD_SCHEMA_MESSAGE = '새 버전이 나왔습니다. 새로 고침해 주세요(앱은 업데이트).'

/**
 * 4423 뒤 브라우저 사본을 못 지운 문서. 남은 사본에는 거절된 글이 있어, 열면 서버에 다시 보내 또 끊기고
 * 잠금을 푼 뒤에는 본문에 합쳐진다. 이 탭이 살아 있는 동안 그 문서는 사본 없이 연다(`localCache` 와 같은 원칙).
 */
const uncachedDocs = new Set<string>()

/** 릴레이가 죽어 있어도 편집은 계속돼야 하므로, 서버 동기화를 무한정 기다리지 않는다. */
const RELAY_WAIT_MS = 1200

/**
 * 문서 하나에 대한 협업 세션을 연다.
 *
 * 본문의 원천은 서버 REST가 아니라 Y.Doc이다. 세 경로로 동기화된다.
 *   - WebSocket 릴레이  : 다른 사람 / 다른 브라우저 / 같은 브라우저의 다른 탭(BroadcastChannel 은 끈다)
 *   - IndexedDB         : 오프라인 영속. 사람이 바뀌면 지우고, 못 지웠으면 쓰지 않는다(`localCache`)
 *
 * 세션은 docId마다 새로 만들어야 하므로 호출하는 컴포넌트를 docId로 key 한다.
 */
export function useCollabSession(docId: string): CollabSession | null {
  const [session, setSession] = useState<CollabSession | null>(null)
  const [reopened, setReopened] = useState(false)

  useEffect(() => {
    // gc: false. 삭제된 내용을 수거하지 않는다. 수거해 버리면 과거 스냅샷을
    // 복원할 수 없어 버전 기록·되돌리기가 성립하지 않는다. 대신 문서가 계속
    // 커지므로, 릴레이(scripts/collab.js · backend realtime/yjs.py)도 같은 설정이어야 한다.
    const doc = new Y.Doc({ gc: false })
    const provider = new WebsocketProvider(relayUrl(), docId, doc, RELAY_PARAMS)
    const persistence =
      docCacheUsable() && !uncachedDocs.has(docId)
        ? new IndexeddbPersistence(docCacheName(docId), doc)
        : null
    // StrictMode의 두 번째 마운트에서 이미 정리된 세션을 넘기지 않도록 막는다.
    let cancelled = false
    // 백엔드는 붙을 때 access 가 만료돼 있거나, 60초마다 하는 재검증에서 세션이 회수돼 있으면
    // 4401 로 닫는다(재검증은 만료를 보지 않는다, 백엔드 #343). y-websocket 은
    // 44xx 를 영구 종료로 보고 다시 붙지 않으므로, HTTP 와 같은 refresh 경로(lib/api.ts)로 세션을
    // 살린 뒤 한 번 다시 붙인다. 살아나지 않으면 진짜 로그아웃. 화면은 오프라인 편집으로 남는다.
    provider.on('closed', (event) => {
      // 4423: 임원이 잠근 문서에 편집을 보냈다(백엔드 #619). 다시 붙어도 같다. 거절된 글이 사본에 남으면
      // 잠금을 푼 뒤 다시 열 때 본문에 합쳐지므로(서버는 못 막는다) 4403 과 같이 사본을 지우고 다시 받는다.
      // 다시 받은 문서는 잠김 표시가 있어 읽기 전용으로 열린다(`DocWorkspace`).
      if (event.code === 4403 || event.code === 4423) {
        // 열람 권한이 회수됐다(백엔드 #421, 붙을 때나 60초 재검증). 다시 붙어도 같다. 볼 수 없게 된
        // 내용을 이 브라우저에 남기지 않고(사용자 결정) 문서·트리를 다시 받는다. 문서 화면은 그 403 으로
        // 권한 없음 화면이 된다(`DocPane`). 그사이 친 글은 남지 않는다. 옛 이름 사본도 지운다.
        // ponytail: 같은 문서를 연 다른 탭은 사본이 지워진 뒤 자기 4403(60초 안)까지 편집마다 닫힌 DB 에
        // 쓰다 예외를 낸다(사본 자체는 안 남는다). 사람이 바뀔 때 사본을 지우는 `localCache` 도 같다.
        provider.disconnect()
        if (event.code === 4423) {
          toastApi.error('문서가 잠겨 있어 이 기기에서 수정한 내용은 저장되지 않았습니다.')
        }
        // 사본을 다 지운 뒤에 다시 연다. 지우기 전에 새 세션이 같은 사본을 열면 거절된 글을 도로 읽는다.
        // 잠김이 바뀌어 화면이 새로 만들어지는 경로(`DocPane` key)는 이걸 기다리지 않으므로, 지우는 동안은
        // 사본 없이 열게 먼저 표시하고 지우기에 성공해야 뺀다.
        if (persistence) uncachedDocs.add(docId)
        globalThis.indexedDB?.deleteDatabase(legacyDocCacheName(docId))
        const cleared = persistence?.clearData().then(
          () => {
            uncachedDocs.delete(docId)
          },
          () => undefined,
        )
        void queryClient.invalidateQueries({ queryKey: docKeys.tree })
        void Promise.all([
          cleared,
          queryClient.invalidateQueries({ queryKey: docKeys.detail(docId) }),
        ]).then(() => {
          // 다시 받은 문서가 열리면(그사이 권한이 돌아왔거나 판정이 잠깐 엇갈렸다) 이 세션은 릴레이도
          // 사본도 끊긴 채라 친 글이 어디에도 안 남는다. 세션을 새로 연다. 되풀이하지 않게 한 번만.
          if (cancelled || reopened) return
          if (queryClient.getQueryState(docKeys.detail(docId))?.status === 'error') return
          setSession(null)
          setReopened(true)
        })
        return
      }
      // 옛 번들이다. 다시 붙어도 같다(y-websocket 도 44xx 는 다시 붙지 않는다). 사본은 남긴다(4403 과 다르다).
      if (event.code === OLD_SCHEMA) {
        toastApi.error(OLD_SCHEMA_MESSAGE)
        return
      }
      // 비밀번호를 먼저 바꾸라는 거절(백엔드 #601). 채팅 소켓과 같이 프로필을 다시 받아 변경 화면으로 보낸다.
      if (event.code === 4428) {
        void reloadMe(queryClient).then(
          (me) => me.must_change_password || provider.connect(),
          () => undefined,
        )
        return
      }
      if (event.code !== 4401) return
      void api('/me').then(
        () => provider.connect(),
        () => undefined,
      )
    })

    let settled = false
    let relayTimeout: number | undefined

    const settle = () => {
      if (cancelled || settled) return
      settled = true
      window.clearTimeout(relayTimeout)
      setSession({
        doc,
        provider,
        isEmpty: doc.getXmlFragment('default').length === 0,
        persistent: persistence !== null,
      })
    }

    const afterLocal = () => {
      if (cancelled) return
      // 로컬만 보고 "빈 문서"라 판단하면, 릴레이에 이미 내용이 있는 문서에
      // 초안을 덧씌운다. 서버 상태까지 받아 본 뒤에 판단한다.
      if (provider.synced) return settle()
      provider.once('sync', settle)
      relayTimeout = window.setTimeout(settle, RELAY_WAIT_MS)
    }
    // 옛 이름 사본의 못 올린 글까지 합친 뒤에 빈 문서를 판단한다. 옛 사본에만 글이 있는 문서를 빈 문서로 보고
    // 초안을 심지 않게. 릴레이 연결은 기다리지 않는다. 늦게 합친 글도 업데이트 하나로 릴레이에 나간다.
    // 어떤 실패에도 `afterLocal` 에 닿게 거부를 삼킨다(못 열면 문서가 영영 안 뜬다).
    const ready = persistence
      ? Promise.all([persistence.whenSynced, readLegacyCache(docId)]).then(([, legacy]) => {
          if (legacy && !cancelled) Y.applyUpdate(doc, legacy)
        })
      : Promise.resolve()
    void ready.catch(() => undefined).then(afterLocal)

    return () => {
      cancelled = true
      window.clearTimeout(relayTimeout)
      provider.destroy()
      void persistence?.destroy()
      doc.destroy()
    }
  }, [docId, reopened])

  return session
}

/**
 * 옛 이름(스키마 번호 없는) 사본의 내용. 없으면 `null`. 본 문서에 옛 이름으로 사본을 물리면 새 칩이 옛 사본에
 * 쓰여 옛 탭이 읽고 지운다. 그래서 임시 문서에 따로 읽어 내용만 넘기고, 옛 사본의 내용은 건드리지 않는다
 * (여는 것만으로 y-indexeddb 가 빈 상태 레코드 하나를 붙인다). y-indexeddb 는 열기에 실패하면 끝났다는
 * 신호를 영영 안 내므로, 제한 시간 안에 못 읽으면 `null` 이다.
 * ponytail: 전원이 새 번들로 넘어간 뒤 이 합치기와 옛 사본을 걷는다.
 */
export async function readLegacyCache(docId: string): Promise<Uint8Array | null> {
  const name = legacyDocCacheName(docId)
  if (!(await hasDocCache(name))) return null
  const tmp = new Y.Doc({ gc: false })
  const old = new IndexeddbPersistence(name, tmp)
  let timer: number | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = window.setTimeout(() => resolve(null), LIST_TIMEOUT_MS)
  })
  try {
    return await Promise.race([old.whenSynced.then(() => Y.encodeStateAsUpdate(tmp)), timeout])
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
    old.destroy().catch(() => undefined)
    tmp.destroy()
  }
}

/** 제목만 바꾸려고 연 연결이 서버 상태를 받아 오기까지 기다리는 한도. */
const TITLE_SYNC_WAIT_MS = 5000
/** 바꾼 제목이 소켓으로 나가기를 기다렸다가 닫는다. 바로 닫으면 보내기 전에 끊길 수 있다. */
const TITLE_FLUSH_MS = 300

/**
 * 문서를 열지 않고 제목만 바꾼다(사이드바의 이름 변경).
 *
 * 제목의 원천은 Y.Doc 이다(`collabState` 의 `useCollabTitle`). 서버 사본(`PATCH /docs/{id}`)만
 * 고치면 문서를 열 때 Y.Doc 의 옛 제목이 다시 보이고, 다음 편집이 그 옛 제목을 서버에 도로
 * 덮어쓴다. 그래서 릴레이에 잠깐 붙어 서버 상태를 받은 **뒤에** 제목을 쓴다. 받기 전에 쓰면
 * 그사이 다른 사람이 고친 제목과 순서 없이 겨뤄 어느 쪽이 남을지 모른다.
 *
 * 본문은 건드리지 않는다. 브라우저 사본(IndexedDB)도 안 연다. 다음에 열 때 릴레이에서 받는다.
 * 릴레이에 못 붙으면 거절한다. 그때 서버 사본만 고치면 위의 어긋남이 생긴다.
 */
export function setCollabTitle(docId: string, title: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = new Y.Doc({ gc: false })
    const provider = new WebsocketProvider(relayUrl(), docId, doc, RELAY_PARAMS)
    // 이 연결은 접속자가 아니다. 그대로 두면 빈 상태가 나가서, 그 문서를 보고 있는 사람의
    // 접속자 줄에 「알 수 없음」 한 명이 잠깐 떴다 사라진다. 소켓이 열리기 전에 비운다.
    provider.awareness.setLocalState(null)
    let done = false
    let written = false
    const finish = (error?: Error) => {
      if (done) return
      done = true
      window.clearTimeout(timeout)
      provider.destroy()
      doc.destroy()
      if (error) reject(error)
      else resolve()
    }
    const unreachable = new Error('문서 서버에 연결하지 못해 이름을 바꾸지 못했습니다.')
    const timeout = window.setTimeout(() => finish(unreachable), TITLE_SYNC_WAIT_MS)
    // 서버가 거절한 연결(로그인이 풀렸다 4401, 볼 권한이 없다 4403, 문서가 없거나 휴지통에 있다 4404,
    // 잠긴 문서다 4423)은 다시 붙어도 같다(y-websocket 은 44xx 를 영구 종료로 보고 `closed` 를 낸다).
    // 5초를 기다리게 하지 않는다.
    provider.on('closed', (event) =>
      finish(
        new Error(
          event.code === 4423
            ? '잠긴 문서입니다. 임원이 잠금을 풀어야 수정할 수 있습니다.'
            : event.code === OLD_SCHEMA
              ? OLD_SCHEMA_MESSAGE
              : '이 문서의 이름을 바꿀 수 없습니다. 삭제되었거나, 볼 권한이 없거나, 로그인이 풀렸습니다.',
        ),
      ),
    )
    provider.on('sync', (synced: boolean) => {
      if (!synced || done || written) return
      written = true
      window.clearTimeout(timeout)
      doc.getMap<string>('meta').set('title', title)
      // 그사이 끊겼으면 제목이 서버에 못 갔다. 성공으로 넘기면 서버 사본만 새 이름이 된다.
      window.setTimeout(
        () => finish(provider.wsconnected ? undefined : unreachable),
        TITLE_FLUSH_MS,
      )
    })
  })
}
