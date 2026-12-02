# 🖥 apps/desktop: Windows 데스크탑 앱 (Tauri 2)

`frontend/`의 웹앱을 그대로 감싸는 **셸**이다. 업무 로직은 하나도 여기 없다.
화면은 웹앱, 데이터는 사내 서버. Windows·Android·iOS가 같은 화면을 공유하는 구조라
셸에 기능을 넣으면 셸마다 다시 만들어야 한다. 넣기 전에 웹앱에서 못 하는 일인지 확인할 것.

산출물은 **`.msi`**. 사내 배포용 (성공 기준 참조).

---

## 사전 준비 (한 번만)

| 필요한 것 | 확인 | 없으면 |
| --- | --- | --- |
| **Rust** (MSVC 툴체인) | `rustc --version` | <https://rustup.rs> |
| **Visual Studio Build Tools** + "C++를 사용한 데스크톱 개발" | `where cl` | [Build Tools 설치 관리자](https://visualstudio.microsoft.com/visual-cpp-build-tools/) |
| **WebView2 런타임** | Windows 11에 기본 탑재 | [Evergreen 설치 관리자](https://developer.microsoft.com/microsoft-edge/webview2/) |

설치 후 `npm run tauri -- info` 로 전부 초록인지 확인한다.

```powershell
cd apps/desktop
npm install
```

---

## 개발

```powershell
npm run dev      # = tauri dev
```

`frontend`의 vite 개발 서버(:5173)를 자동으로 띄우고 그 화면을 창에 붙인다.
**MSW 목이 그대로 살아 있으므로 백엔드 없이도 전 화면이 돈다.**

`npm run dev` 가 채팅·Yjs 릴레이(:1234)까지 같이 띄우므로 따로 켤 것은 없다.
릴레이만 재시작하려면 `cd frontend && npm run server`.

> vite 포트는 `strictPort`로 5173에 고정돼 있다. 셸의 `devUrl`이 이 번호를 보고 있어서,
> vite가 5174로 비켜 가면 셸이 빈 창을 띄우기 때문이다.

---

## 배포 빌드

```powershell
npm run build    # = tauri build → src-tauri/target/release/bundle/msi/Zenith_0.1.0_x64_ko-KR.msi
```

`frontend`를 프로덕션 빌드한 뒤 `.msi`로 묶는다.

### 만든 `.msi` 가 있는 곳

본판과 시연판 모두 같은 폴더에 떨어진다. 레포 루트 기준 `apps/desktop/src-tauri/target/release/bundle/msi/` 이다.
파일 이름의 `0.1.0` 은 `tauri.conf.json` 의 `version` 이다.

| 판 | 명령 (`apps/desktop` 에서) | 파일 |
| --- | --- | --- |
| 본판(직원용) | `npm run build` | `Zenith_0.1.0_x64_ko-KR.msi` 와 업데이트 서명 `Zenith_0.1.0_x64_ko-KR.msi.sig` |
| 사외 시연판 | `npm run build:demo` | `Zenith Demo_0.1.0_x64_ko-KR.msi` (서명 파일 없음) |

같은 버전으로 다시 빌드하면 같은 이름의 파일을 덮어쓴다. 남겨 둘 판은 빌드 전에 다른 곳으로 옮긴다.

### ⚠️ 서버 주소를 반드시 지정할 것

프로덕션 빌드에서는 MSW 목이 통째로 사라지고, 셸 화면은 Windows 설치본 기준 `http://tauri.localhost`에서 뜬다(macOS·Linux 는 `tauri://localhost`). 백엔드 `CORS_ORIGINS` 에 넣는 값이 이것이다.
그래서 `/api` 상대경로는 사내 서버가 아니라 **셸 자신에게** 간다. 서버 오리진을 박아야 한다.

`frontend/.env.production` (커밋되지 않는다. `frontend/.env.example` 참고):

```
VITE_SERVER_ORIGIN=https://192.168.219.8
```

직원용 본판은 사내망 HTTPS 입구(`https://192.168.219.8`, 2026-11-16)로 빌드한다. Tailscale 주소(`*.ts.net`)로 빌드하면
Tailscale 을 깔지 않은 PC 에서는 서버에 닿지 못해 로그인 화면이 「서버에 연결할 수 없습니다.」를 띄운다.
이 주소는 Caddy 자체 CA 인증서라 **PC 마다 루트 인증서를 한 번 넣어야 한다**(`infra/README.md` 의 TLS · 사이트 이름 절, 사내망 HTTPS).

서버가 옮겨 가면 새 주소로 다시 빌드해 배포한다. 옛 서버가 살아 있는 동안 업데이트로 내보내면 직원이 다시 깔 필요가 없다.
개발 빌드(`npm run dev`)에서만 콘솔의 `localStorage.setItem('zenith.serverOrigin', 'https://주소')` 로 붙는 서버를 바꿀 수 있다
(`frontend/src/lib/serverOrigin.ts`). 배포본은 이 값을 읽지 않는다. 저장소의 한 줄로 붙는 서버가 바뀌면 안 되기 때문이다.

그림(`<img>`·CSS `url()`)은 앱 자신과 이 서버 주소에서만 받는다. 셸 정책(`tauri.conf.json` 의 `img-src`)은 서버 주소를 몰라 열려 있고,
웹앱이 켜질 때 지금 붙은 서버 주소로 정책을 하나 더 건다(`frontend/src/lib/desktop.ts` 의 `restrictImageSources`).
문서·채팅에 섞여 든 바깥 그림 주소가 사내망 밖으로 요청을 내지 못하게 하려는 것이다. 웹은 Caddy 헤더가 같은 일을 한다.

> **서버 주소는 https 여야 로그인된다.** 셸은 서버와 오리진이 달라 세션 쿠키가 `SameSite=None; Secure` 로
> 와야 실리고(#503), 서버는 셸 오리진에서 평문으로 온 로그인을 400 `SHELL_NEEDS_HTTPS` 로 거절한다.
> 서버 `.env` 의 `CORS_ORIGINS` 에 `http://tauri.localhost` 가 들어 있어야 한다. 실제 설치본 로그인은 아직 확인 전이다.

---

## 자동 업데이트

앱이 켜질 때와 그 뒤 30분마다 웹앱이 셸에 `check_update` 를 부르고, 셸은 `{서버}/desktop/latest.json` 을 본다.
새 버전이면 웹앱이 오른쪽 아래에 「업데이트 가능」 카드를 띄운다(`UpdateCard`, 하던 일을 막지 않는다).
「업데이트」를 누르면 `install_update` 가 `.msi` 를 받아 서명을 확인하고 설치 프로그램(진행 막대만 보이는 passive 모드)을 띄운다.
앱은 닫혔다가 설치가 끝나면 다시 뜬다. 카드를 닫으면 지금 버전으로 계속 쓰고, 다음에 켤 때 다시 알린다.
서버 주소를 모르는 개발 모드에서는 건너뛴다.

- **서명키**: 업데이트 설치본은 Tauri 서명키(minisign)로 검증한다. 공개키는 `tauri.conf.json` 의
  `plugins.updater.pubkey`, 개인키는 빌드 PC 의 `~/.tauri/zenith-updater.key`(레포 밖, 비밀번호 없음).
  **개인키를 잃으면 이미 설치된 앱에 업데이트를 보낼 수 없다.** 전 직원이 `.msi` 를 손으로 다시 깔아야 한다. 백업해 둘 것.
- **TLS**: 셸은 Windows 인증서 저장소를 믿는다(`native-tls`). Caddy 루트를 PC 에 넣었으면 그대로 된다.
- **UAC**: `.msi` 는 컴퓨터 전체 설치(`C:\Program Files`)라 업데이트 때 관리자 확인 창이 뜬다. 관리자 권한이 없는 사람은
  설치를 고르면 앱이 꺼진 채로 남는다(다시 켜면 옛 버전으로 뜬다). 그래서 묻고 설치한다. 그런 PC 는 IT 가 `.msi` 를 깐다.
- **되돌리기 차단**: 매니페스트의 버전 번호는 서명 대상이 아니다. 예전 `.msi` 를 새 버전인 척 내밀어도
  `bundle.windows.allowDowngrades: false` 라 설치가 거부된다.

### 릴리스 절차

```powershell
# 1) tauri.conf.json 의 version 을 올린다. 같은 버전이면 업데이트가 안 간다
#    그 PR 을 머지하고 main 을 당겨 온 자리에서 바로 2) 로 간다 (아래 "버전 기록")
# 2) 서명해서 빌드
# tauri build 는 _PATH 가 붙은 변수를 읽지 않는다. 이 변수에 키 파일 경로나 키 내용을 넣는다
$env:TAURI_SIGNING_PRIVATE_KEY = "$HOME\.tauri\zenith-updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
npm run build
# 3) 매니페스트
npm run manifest -- https://192.168.219.8
# 4) 서버에 올린 뒤 버전 기록을 남긴다 (version 을 올린 PR 이 머지된 main 에서. 늦게 돌려도 같은 커밋에 달린다)
npm run tag
```

`src-tauri/target/release/bundle/msi/` 의 `.msi` 와 `latest.json` 을 서버의 `infra/desktop/` 폴더에 놓는다
(Caddy 가 `/desktop/` 으로 내준다, `infra/README.md` "데스크톱 앱 업데이트"). 재시작은 필요 없다.
매니페스트의 `.msi` 주소는 만들 때 준 서버 주소로 박힌다. 서버를 옮기면 매니페스트를 다시 만든다.
개인키 없이 `npm run build` 하면 서명 단계에서 실패한다. 배포본은 전부 서명돼야 하므로 의도한 것이다.

**버전 기록.** `npm run tag` 는 `version` 을 올린 커밋에 `desktop-v0.1.6` 꼴 태그를 달고, 앞 버전 태그 뒤로 들어온
웹앱·셸 변경(PR 제목) 목록을 GitHub 릴리스에 적는다(`gh` 로그인 필요). 브랜치가 `main` 하나라 어느 버전에 무엇이 들어갔는지는
이 태그와 릴리스가 기록한다. 무엇이 적힐지만 먼저 보려면 `npm run tag -- --dry`. 두 버전 사이를 터미널에서 보려면
`git log --oneline desktop-v0.1.5..desktop-v0.1.6 -- :/frontend :/apps/desktop`.

목록은 `version` 을 올린 커밋까지다. 그 커밋 뒤, 빌드 전에 main 에 들어온 변경은 설치본에는 실리지만 목록에는 다음 버전으로 적힌다.
그래서 `version` PR 은 빌드 직전에 머지한다. 목록에 적힌 것은 그 버전에 반드시 들어 있다(거꾸로는 아닐 수 있다).

### 사외 시연판

```sh
npm run build:demo   # → src-tauri/target/release/bundle/msi/Zenith Demo_0.1.0_x64_ko-KR.msi
```

회사 밖 사람 PC 에 깔아 보여 주는 판이다. 서버 없이 목 데이터로 돌고(`frontend` 의 `npm run demo` 빌드, 실명은 가명),
채팅·문서 릴레이도 앱 안에서 돈다(`frontend/src/mocks/inlineRelay.ts`). 혼자 쓰는 앱이라 다른 사람의 답은 없고,
트레이 메뉴의 「종료」로 끄면 대화·편집은 처음 상태로 돌아간다(창의 X 는 트레이로 숨기기, 문서 첨부는 남는다). 설정 차이는 `tauri.demo.conf.json` 하나다. 앱 id(`identifier`)가 달라 직원용 앱과
따로 깔리고, 업데이트 서명이 없어 개인키가 필요 없으며, 시작 프로그램에 스스로 넣지 않는다.

---

## 구성

```
apps/desktop/
├─ package.json          Tauri CLI · dev/build 스크립트
├─ scripts/manifest.mjs  업데이트 매니페스트(latest.json) 생성
├─ scripts/tag.mjs       버전 태그와 GitHub 릴리스(그 버전에 든 변경 목록) 생성
├─ app-icon.png          아이콘 원본 1024² (바꾸면 npm run icons)
└─ src-tauri/
   ├─ tauri.conf.json    창 크기 · CSP · 번들(.msi) 설정
   ├─ tauri.demo.conf.json  사외 시연판(npm run build:demo)이 위 설정에서 바꾸는 것
   ├─ Cargo.toml
   ├─ capabilities/      셸이 웹앱에 허용하는 권한. 파일시스템·셸 실행은 닫혀 있다.
   ├─ icons/             생성물 (Windows/macOS/Android/iOS 전 사이즈)
   └─ src/{main,lib}.rs  창 띄우기 · 트레이 · 자동 시작 · 업데이트 확인. 업무 로직은 없다
```

### 프론트엔드 쪽 짝

| 파일 | 역할 |
| --- | --- |
| `frontend/src/lib/serverOrigin.ts` | REST·WebSocket·이미지 URL 앞에 서버 오리진을 붙인다 |
| `frontend/src/lib/desktop.ts` | 바깥 링크를 기본 브라우저로 넘긴다 · OS 알림(`notify`) · 업데이트 확인·설치(`findUpdate`·`installUpdate`, 화면은 `components/layout/UpdateCard.tsx`) · 그림 출처를 붙은 서버로 좁힌다(`restrictImageSources`) |
| `frontend/src/features/chat/ChatSocketProvider.tsx` | 채팅 소켓을 로그인 구역 전체에서 하나만 연결 |

모두 브라우저에서는 아무 일도 하지 않는다. 웹앱은 Tauri npm 패키지에 의존하지 않고,
셸이 노출하는 `window.__TAURI__` 전역만 본다.

---

## 늘 켜 두기 (트레이 · 자동 시작)

필요할 때만 켜는 앱이 아니라 하루 내내 떠 있는 업무 공간이어야 알림이 끊기지 않는다.

- **창 닫기(X)는 숨기기다.** 앱은 트레이에 남아 채팅 토스트를 계속 띄운다. 완전히 끄려면 트레이 메뉴의 「종료」.
- **트레이 아이콘**: 왼쪽 클릭은 창 열기, 오른쪽 클릭은 메뉴(제니스 열기 · PC 켤 때 같이 켜기 · 종료).
- **PC 켤 때 같이 켜기**는 설치본을 처음 실행할 때 한 번 켠다(`HKCU\…\CurrentVersion\Run` 의 `Zenith`, 인자 `--autostart`).
  이렇게 켜지면 창 없이 트레이에만 뜬다. 끄면 그대로 둔다. 「한 번 켰음」 표시는
  `%APPDATA%\kr.zenith.desktop\autostart-initialized` 다. 개발 빌드는 설치본과 같은 이름을 써서 자동으로 켜지 않는다(메뉴로는 켜진다).
- 관리자 권한으로 실행하면 플러그인이 `HKLM`(그 PC 의 모든 사용자)에 등록하고, 나중에 일반 권한으로는 메뉴로 끄지 못한다.
- `.msi` 를 지워도 이 등록은 남는다(설치 프로그램이 만든 값이 아니라서). 남은 값은 없는 exe 를 가리킬 뿐 해는 없다.
- **두 번 실행해도 하나다.** 바탕화면 아이콘을 다시 누르면 새 창 대신 숨은 창이 앞으로 나온다.
- 트레이로만 떠 있을 때 새 버전이 있으면, 설치할지 묻는 창은 사용자가 창을 열 때까지 기다린다. 업데이트 뒤 다시 켜질 때는 창을 띄운다.

- Windows 11 은 새 트레이 아이콘을 시계 옆 `^` 숨은 칸에 넣는다. 늘 보이게 하는 것은 사용자만 할 수 있다(아이콘을 작업
  표시줄로 끌어 놓거나, 설정 → 개인 설정 → 작업 표시줄 → 기타 시스템 트레이 아이콘). 배포 안내에 넣는다.

> 2026-10-22 확인(`tauri dev` 와 설치본 둘 다): 닫기 신호 뒤 창 숨김·프로세스 유지, 두 번째 실행은 곧바로 꺼지고 기존 창 표시,
> `--autostart` 실행은 창 숨김. 설치본 첫 실행에 `HKCU` Run 등록, 숨긴 채 AUMID 토스트 표시, 트레이 클릭·메뉴는 사람 손으로 확인.
> 업데이트 뒤 창 띄우기는 아직 실측하지 않았다. 이 변경으로 tauri 가 2.11 에서 2.12 로 올라갔다.

---

## 알림 (Windows 토스트)

새 채팅이 오면 토스트를 띄운다. 조건은 두 가지다.

- 내가 보낸 메시지가 아닐 것
- **창을 보고 있지 않을 것** (`document.hasFocus()`). 화면에 이미 보이는데 토스트까지 겹치면 방해다

제목은 `#개발 · 박동현`, DM이면 상대 이름만. 구현은 `useChatSocket.ts`의 `notifyIncoming`이다.

### ⚠️ 개발 모드에서는 토스트가 불안정하다

Windows 토스트는 발신 앱이 **AppUserModelID(AUMID)** 로 등록돼 있어야 한다. 등록은 시작 메뉴
바로가기가 나른다.

`.msi`로 설치하면 `Zenith.lnk`가 AUMID `kr.zenith.desktop`을 달고 만들어진다. 그런데
`tauri dev`로 띄우면 알림 플러그인이 `zenith-desktop.lnk`를 따로 만들면서 **AUMID 자리에
디버그 exe의 전체 경로를 넣는다.** 그건 유효한 AUMID가 아니라서 토스트가 엉뚱한 이름으로
뜨거나 아예 표시되지 않는다.

> 2026-09-01 실측 (`Shell.Application`으로 바로가기 속성을 직접 읽음)
>
> | 바로가기 | AUMID |
> | --- | --- |
> | `…\Start Menu\Programs\Zenith\Zenith.lnk` (설치본) | `kr.zenith.desktop` |
> | `…\Start Menu\Programs\zenith-desktop.lnk` (dev가 생성) | `C:\…\target\debug\zenith-desktop.exe` |
>
> dev에서는 첫 토스트만 내용이 정확한 채로 "Windows PowerShell" 이름으로 떴고 이후 3회는
> 표시되지 않았다. 설치본 AUMID로 토스트를 직접 쏘면 발신 앱이 "Zenith", 아이콘도 제니스
> 마크로 정상 표시된다. `HKCU\Software\Classes\AppUserModelId\…`를 손으로 등록하는 것은
> 소용없다. 바로가기가 나르는 값이 이기기 때문이다.

**알림을 검증하려면 `.msi`를 설치한 뒤 테스트할 것.** 개발 중에는 알림 로직 자체
(조건 판정·제목·본문)를 화면 안 배지로 확인하는 편이 빠르다.

dev 실행이 남긴 `zenith-desktop.lnk`는 시작 메뉴에 계속 남는다. 지우려면:

```powershell
Remove-Item "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\zenith-desktop.lnk"
```

### 알림 테스트 방법

앱과 릴레이(`npm run dev` 가 함께 띄운다)가 떠 있는 상태에서, 로그인한 사람과
**다른 사용자**로 메시지를 밀어넣는다.

```powershell
$body = [Text.Encoding]::UTF8.GetBytes('{"userId":"u-2","body":"테스트"}')
Invoke-RestMethod "http://localhost:1234/chat/channels/c-dev/messages" -Method Post `
  -ContentType "application/json; charset=utf-8" -Body $body
```

채널은 `c-dev`·`c-notice`·`c-random`·`dm-u1-u2`. 창을 최소화한 뒤 보내야 토스트 조건이 맞는다.

---

## 아이콘 교체

`app-icon.png`(1024×1024, 여백 포함)를 갈아 끼우고:

```powershell
npm run icons
```

---

## 아직 안 한 것

- **코드 서명**(Authenticode). 서명 없는 `.msi`는 처음 설치할 때 "알 수 없는 게시자" 경고가 뜬다.
  2026-09-23 보류했다: 업데이트는 위의 Tauri 서명키로 검증하고 SmartScreen 을 거치지 않아서, 막아 주는 것이
  첫 설치 경고뿐이다. 인증서(자체 서명 + 사내 PC 신뢰 배포, 또는 상용)가 정해지면
  `bundle.windows.certificateThumbprint` 를 채운다.
- **딥링크·작업표시줄 배지**. 요구사항 확정 전. 트레이는 위 「늘 켜 두기」.
- **알림 범위**. 채팅뿐이다. 멘션·댓글·결재 알림은 `받은 알림`(M2) 설계가 정해진 뒤에 붙인다.
  알림을 누르면 창만 앞으로 꺼낸다(셸의 `notify` 명령). 해당 채널로 이동하는 것은 아직 없고, 앱을 종료한 뒤
  알림 센터에서 누르는 경우는 받지 못한다(COM 활성화기 미등록).
