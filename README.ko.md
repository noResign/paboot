<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/mascot-hero-dark.png">
    <img src="docs/media/mascot-hero.png" alt="paboot mascot" width="140">
  </picture>
</p>

<h1 align="center">paboot</h1>

<h3 align="center">내 컴퓨터에서 키우는 퍼스널 에이전트와 나만의 AI 캐비닛</h3>

<p align="center">
  모델이 바뀌어도 기억은 내 머신에 남습니다 —— 상반된 입장의 참모들과 「캐비닛 회의」로 치열하게 토론하고,<br/>
  모든 로컬 런타임을 구동하며, 초대 링크 하나로 친구 컴퓨터의 에이전트도 같은 룸에 불러 협업하세요.
</p>

<p align="center">
  <a href="https://github.com/noResign/paboot/releases/latest"><img src="https://img.shields.io/github/v/release/noResign/paboot?color=0E9F86&cacheSeconds=3600" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/@noresign/paboot"><img src="https://img.shields.io/npm/v/@noresign/paboot?color=0E9F86" alt="npm"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20iOS%20%C2%B7%20Android-0E9F86" alt="Platforms">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0E9F86" alt="License"></a>
</p>

<p align="center">
  <a href="#quick-start">🚀 빠른 시작</a> &nbsp;·&nbsp;
  <a href="https://github.com/noResign/paboot/releases">💻 다운로드</a> &nbsp;·&nbsp;
  <a href="daemon/docs/daemon.md">📖 문서</a> &nbsp;·&nbsp;
  <a href="desktop/README.md">🖥️ 데스크톱</a> &nbsp;·&nbsp;
  <a href="android/README.md">📱 Android</a> &nbsp;·&nbsp;
  <a href="ios/README.md">🍎 iOS</a>
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">中文</a> | <a href="README.ja.md">日本語</a> | <strong>한국어</strong>
</p>

<br/>

<!-- TODO: desktop.png를 실제 고해상도 데스크톱 「캐비닛 회의 / 멀티 어시스턴트 룸」 스크린샷이나 10~15초 GIF로 교체해 주세요 (AI 목업 생성으로 인한 텍스트 깨짐 방지) -->
<p align="center">
  <img src="docs/media/desktop.png" alt="paboot 데스크톱 및 모바일" width="900">
</p>

<p align="center"><em>하나의 로컬 퍼스널 에이전트: 데스크톱에서 깊이 있는 오케스트레이션 · 모바일에서 실시간 스트리밍 및 권한 승인 · 데이터 100% <code>~/.paboot</code> 보관</em></p>

<br/>

## ✨ 왜 paboot인가요?

일상 대화는 ChatGPT에서, 코딩은 Claude Code에서, 자료 조사는 또 다른 도구에서 하다 보면 **'내가 누구인지'에 대한 기억이 여러 클라우드와 휘발성 터미널에  조각조각 갇히게 됩니다**. 도구를 바꿀 때마다 자기소개를 다시 해야 하고, 중요한 결정을 내릴 때 단일 LLM은 내 말에 무조건 맞장구치기 일쑤입니다.

**paboot**는 여러분의 컴퓨터에서 상주 데몬(Daemon)으로 실행되며 세 가지 계층을 하나의 퍼스널 허브로 묶어 줍니다:

1. **🧠 로컬 기억에 뿌리내린 에이전트 (Memory &amp; Knowledge)**: 사실, 선호, 인간관계, 미완료 할 일(Open Loops)과 검증 가능한 Markdown 지식 베이스가 내 머신에 축적되어 모델이나 CLI를 바꿔도 맥락이 사라지지 않습니다.
2. **🏛️ 나만의 「AI 캐비닛」과 룸 협업 (Cabinet &amp; Rooms)**: 1:1 채팅창을 넘어 `@멘션`으로 여러 전담 어시스턴트를 부리는 그룹 룸을 운영하거나, 상충하는 입장의 참모들이 먼저 토론해 실행 계획을 도출하는 **「캐비닛 회의」**를 열 수 있습니다.
3. **🤝 머신을 넘나드는 에이전트 팀플레이 (Peer Sharing)**: 초대 링크 하나만 보내면 친구 컴퓨터(또는 내 원격 서버)의 paboot 어시스턴트를 내 룸으로 초대해 각자의 연산 자원과 권한 경계를 유지한 채 함께 일할 수 있습니다.

```mermaid
flowchart LR
  Clients["📱 iOS / Android<br/>🖥️ macOS / Win / Linux"] <-->|"HTTP + SSE<br/>끊김 없는 실행 · 원격 승인"| Daemon["🏠 내 컴퓨터 (~/.paboot)<br/>장기 메모리 · 검증 지식 베이스 · 룸 & 캐비닛"]
  Daemon --> Runtimes["⚡ 내장 에이전트 (API 키만 입력)<br/>Claude Code · Codex · DeepSeek · Antigravity"]
  Daemon <-->|"초대 링크 직접 연결"| Peer["🤝 친구 또는 다른 머신의<br/>paboot 에이전트"]
```

- **100% 로컬 데이터 주권**: 오픈 소스, 계정 가입 불필요, 데이터 수집 제로. SQLite, 메모리, 지식, 토큰 모두 내 디스크를 벗어나지 않습니다.
- **설치 즉시 사용 &amp; 엔진 독립적**: 프로세스 내 **내장 에이전트**(모델 API 키 하나면 즉시 동작)를 기본 탑재했으며, 로컬에 설치된 **Claude Code**, **Codex**, **DeepSeek Harness**, **Antigravity**도 그대로 연결해 구동할 수 있습니다.

<br/>

## 🧠 제1막 · 모델은 바뀌어도 기억은 내 컴퓨터에 남습니다

지속적인 기억이 없다면 에이전트는 일회용 도구에 불과합니다. paboot는 특정 모델 제공자에 종속되지 않는 메모리·지식 계층을 `~/.paboot`에 유지합니다:

- **장기 메모리 자동 추출 및 충돌 해결**: 퍼스널 스페이스(및 메모리를 켠 프로젝트 워크스페이스) 대화에서 **사실, 선호, 관계, 프로필, 미완료 작업(Open Loops)**을 자동 추출합니다. 중복 제거, 모순 판정, 엔티티 병합을 거쳐 토큰 예산에 맞춰 컨텍스트에 주입하며 필요할 때 도구로 즉시 조회할 수 있습니다.
- **투명한 조회, 수정, 완전한 망각**: 맥락 오염을 막기 위해 퍼스널 스페이스는 기본 켜짐, 코드 워크스페이스는 기본 꺼짐으로 동작합니다. 타임라인 조회와 수동 수정이 가능하며, 삭제 시 툼스톤(Tombstone)을 남겨 과거 대화에서 다시 추출되는 일을 방지합니다. 자세한 내용은 [memory 문서](daemon/docs/memory.md)를 참고하세요.
- **파일이 곧 원본인 검증형 지식 베이스**: Markdown 문서와 `.meta.json`(출처, 검토 상태, 해시)이 검증 가능한 지식 베이스를 이룹니다. 확인 완료(Confirmed)된 문서는 가벼운 포인터로 주입되어 필요할 때 본문을 읽으며 `.zip` 내보내기도 지원합니다. 자세한 내용은 [knowledge 문서](daemon/docs/knowledge.md)를 참고하세요.

<br/>

## 🏛️ 제2막 · 무조건 맞장구치는 단일 AI를 넘어: 「캐비닛 회의」와 룸

### 캐비닛 회의 — 나만의 AI 싱크탱크

아키텍처 리팩터링, 제품 방향성 비교, 중요한 인생 계획 등 고민되는 아이디어를 캐비닛에 맡겨 보세요. 데몬이 **의도적으로 상반된 관점을 가진 2~5명의 읽기 전용 어드바이저**를 구성하고 **진행자(의장)**가 체계적인 4단계 토론을 이끕니다:

```mermaid
flowchart LR
  S1["1. 조사 Survey<br/>진행자가 워크스페이스를 점검해<br/>사실과 제약 조건 브리핑"] --> S2["2. 독립 제안 Diverge<br/>서로의 의견을 보지 않은 채<br/>독자적인 경로 제안"]
  S2 --> S3["3. 상호 비평 Critique<br/>서로의 제안을 읽고<br/>2~3라운드 비평 및 수정"]
  S3 --> S4["4. 수렴 Synthesize<br/>핵심 쟁점을 보존한 채<br/>단계별 구현 계획 저장"]
```

- **토론에서 실행까지 원스톱**: 수렴된 구현 계획(추천 경로 및 대안별 트레이드오프 포함)은 워크스페이스 지식 베이스에 자동 저장되며 클릭 한 번으로 구현 세션에 넘겨 바로 착수할 수 있습니다.
- **회의 중 개입 및 재사용 가능한 참모진**: 회의 도중 추가 요구사항을 큐에 넣거나 라운드를 연장·조기 수렴할 수 있으며, 마음에 드는 어드바이저는 워크스페이스 참모 템플릿으로 저장해 다음 회의에 다시 소집할 수 있습니다(데스크톱 지원, [panels 문서](daemon/docs/panels.md) 참고).

### 멀티 어시스턴트 그룹 채팅 룸 (Rooms)

- **하나의 세션이 곧 하나의 룸**: 워크스페이스마다 런타임, 모델, 페르소나, 읽기 전용 상한이 다른 여러 어시스턴트를 정의할 수 있습니다(쓰기 충돌 방지를 위해 한 룸당 쓰기 가능한 에이전트는 최대 1개).
- **`@` 멘션 기반 병렬 디스패치**: `@이름`으로 담당자를 지목하고 `@all`로 전체 브로드캐스트하며, 멘션이 없으면 리드 에이전트가 응답합니다. 한 턴 안의 여러 에이전트는 병렬로 실행되고 같은 에이전트의 작업은 직렬 큐로 안전하게 처리됩니다.

<br/>

## 🤝 제3막 · 단일 머신의 고립을 넘어: 머신 간 에이전트 협업

대부분의 멀티 에이전트 도구는 한 컴퓨터 안에서 혼자 주고받는 데 그치지만, paboot는 서로 다른 컴퓨터와 사람들의 에이전트를 연결합니다:

- **초대 링크 하나로 한 방에 합류**: 내 전담 어시스턴트를 초대 링크로 공유하면 친구(또는 내 원격 워크스테이션·서버)가 자신의 세션 룸에서 곧바로 `@어시스턴트`를 멘션해 함께 작업할 수 있습니다.
- **독립적인 연산과 권한 경계**: 초대된 원격 에이전트는 소유자의 머신에서 소유자의 자격 증명과 컨텍스트로 실행됩니다. 비인가 접근은 기본 거부되며, 내장 읽기 전용 공유는 워크스페이스 및 민감 파일 경계를 강제하고 셸을 마운트하지 않습니다.

<br/>

## ⚡ 탄탄한 실행 기반: 모든 런타임 × 네이티브 3종 클라이언트

### 1. 외부 CLI가 필요 없는 내장 에이전트 + 주요 외부 코딩 CLI

| 런타임 | 실행 위치 | 요구 사항 및 특징 |
| :--- | :--- | :--- |
| **내장 에이전트 (기본)** | Daemon 프로세스 내 | **외부 CLI 불필요** — Anthropic / OpenAI / DeepSeek 또는 OpenAI 호환 API 키 하나면 즉시 동작. `Read`/`Write`/`Edit`/`Grep`/`Glob`, `Bash`, `WebSearch`/`WebFetch`, `AskUserQuestion`, `TodoWrite`, stdio MCP 서버, `SKILL.md` 스킬, 이미지 입력 내장 |
| **Claude Code** | 로컬 외부 CLI | 로컬 `claude` 로그인 세션 및 고유 도구 체인 그대로 활용 |
| **Codex** | 로컬 외부 CLI | `codex app-server` JSON-RPC 기반 구동 |
| **DeepSeek Harness** | 로컬 외부 CLI | `dsh acp` JSON-RPC 기반 구동 |
| **Antigravity** | 로컬 외부 CLI | `agy acp` JSON-RPC 기반 구동 |

### 2. 네이티브 Desktop · iOS · Android 클라이언트

세 클라이언트 모두 웹 래퍼가 아닌 네이티브 앱으로 구현되었으며 `daemon/src/types/api.ts` 전송 규약과 `docs/ui/` 디자인 시스템을 공유합니다:

- **연결이 끊겨도 멈추지 않는 실행**: 에이전트 실행과 클라이언트 연결이 완전히 분리되어 휴대폰 화면을 잠그거나 앱을 전환하거나 엘리베이터에서 네트워크가 끊겨도 컴퓨터의 작업은 계속 진행됩니다.
- **모바일 실시간 도구 승인**: 세션별로 `ask` / `acceptEdits` / `bypass` 모드를 설정할 수 있습니다. `ask` 모드에서는 파일 쓰기, 허용 목록 외 Bash 명령, MCP 호출이 휴대폰과 데스크톱에 실시간 알림으로 표시되며 타임아웃 시 자동 거부됩니다.
- **비파괴 Git Diff 및 예약 작업**: 로컬 Git index나 `HEAD`를 전혀 건드리지 않고 모바일에서 파일 트리와 변경 diff를 확인할 수 있으며, 자연어로 AI에게 cron 예약 작업을 작성하게 해 데몬에서 주기적으로 실행할 수 있습니다.

| 세션 목록 | 스트리밍 채팅 | 새 세션 | 파일 &amp; Diff | 워크스페이스 | 설정 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| <img src="docs/media/session_dir.jpg" width="135" alt="세션 목록"> | <img src="docs/media/session.jpg" width="135" alt="채팅"> | <img src="docs/media/create_session.jpg" width="135" alt="새 세션"> | <img src="docs/media/file_full.jpg" width="135" alt="파일 및 diff"> | <img src="docs/media/workspace_manage.jpg" width="135" alt="워크스페이스"> | <img src="docs/media/setting.jpg" width="135" alt="설정"> |

<br/>

<a id="quick-start"></a>

## 🚀 30초 빠른 시작

### 방법 1: 데스크톱 앱 (추천 · Node / CLI 설치 불필요)

**[GitHub Releases](https://github.com/noResign/paboot/releases)**에서 운영체제(macOS / Windows / Linux)에 맞는 설치 파일을 내려받아 실행하세요:

1. **Node.js나 외부 CLI 불필요**: 데스크톱 앱에 데몬 런타임이 내장되어 있어 실행 중인 데몬이 없으면 백그라운드에서 자동으로 시작합니다.
2. **API 키만 입력하면 준비 끝**: 설정에서 원하는 모델 제공자의 API 키를 입력하면 내장 에이전트를 바로 사용할 수 있으며, 로컬에 설치된 Claude Code / Codex / DeepSeek / Antigravity도 자동으로 감지합니다.
3. **휴대폰 동시 연결**: 같은 LAN에 있는 iOS / Android 앱에서 데스크톱에 표시된 LAN 주소와 `~/.paboot/token`을 입력하면 동일한 에이전트에 접속됩니다.

### 방법 2: 단독 Daemon 배포 (상시 켜진 PC / 서버 + 모바일 접속)

**Node.js `>= 24.9`**가 필요합니다(내장 `node:sqlite`를 사용하므로 네이티브 애드온 컴파일 불필요):

```bash
npm install -g @noresign/paboot

# 내장 퍼스널 스페이스(~/.paboot/spaces/life/workspace)로 바로 시작
paboot

# 또는 특정 프로젝트 디렉터리를 지정해 시작
paboot --workspace /path/to/your/project
```

- 인증 토큰은 `~/.paboot/token`에 저장됩니다(파일 삭제 시 재발급되며 `--token`으로 직접 지정 가능).
- 전체 플래그, 환경 변수, HTTP/SSE API 명세는 [daemon/README.md](daemon/README.md)에서 확인할 수 있습니다.

---

<details>
<summary><strong>🔌 선택 사항: 로컬 Claude Code / Codex / DeepSeek Harness / Antigravity 연결</strong></summary>

<br/>

외부 에이전트 CLI는 **데몬이 실행되는 머신**에 설치 및 로그인되어 있어야 하며 시작 시 자동 감지됩니다:

- **Claude Code**: [공식 문서](https://code.claude.com/docs)에 따라 설치 후 `claude auth login` 실행
- **Codex CLI**: [공식 문서](https://developers.openai.com/codex/cli)에 따라 설치 후 `codex login` 실행
- **DeepSeek Harness**: `npm install -g @deepseek-ai/dsh` 실행 후 `DEEPSEEK_API_KEY` 환경 변수 또는 `dsh web`의 **Settings → Models**에서 자격 증명 설정
- **Antigravity CLI**: [공식 문서](https://antigravity.google/docs/cli/reference)에 따라 설치(`curl -fsSL https://antigravity.google/cli/install.sh | bash` 또는 `brew install --cask antigravity-cli`) 후 `agy`(또는 `agy acp --login`)로 로그인

</details>

<details>
<summary><strong>🐳 Docker로 서버 또는 NAS에 배포하기</strong></summary>

<br/>

```bash
cd daemon
PABOOT_UID=$(id -u) PABOOT_GID=$(id -g) docker compose up -d --build

# 생성된 인증 토큰 확인
docker exec paboot cat /home/paboot/.paboot/token

# 내장 에이전트는 즉시 동작하며, 외부 CLI가 필요하면 컨테이너 내부에 설치하세요:
docker exec -it paboot npm i -g @anthropic-ai/claude-code
docker compose restart daemon
```

호스트 볼륨 마운트 및 이미지 배포 안내는 [daemon/docs/docker.md](daemon/docs/docker.md)와 [docker-compose.yml](daemon/docker-compose.yml)을 참고하세요.

</details>

<details>
<summary><strong>🌐 외부 네트워크에서 원격 접속하기 (Tailscale / WireGuard 권장)</strong></summary>

<br/>

기본적으로 데몬은 로컬 네트워크(LAN)에서만 수신 대기합니다. 외출 중 휴대폰으로 집이나 사무실 머신에 연결하려면:

1. **메시 VPN (권장 —— 종단간 암호화, 포트 개방 및 인증서 설정 불필요)**
   - 컴퓨터와 휴대폰을 동일한 **Tailscale**, **ZeroTier** 또는 **WireGuard** 가상 네트워크에 연결합니다.
   - 데몬 설정 변경 없이 가상 내부 IP와 포트로 LAN에 있는 것처럼 안전하게 접속할 수 있습니다.
2. **SSH 역방향 터널 (임시 개인용으로만 권장)**
   - `ssh -N -R`로 중계할 경우 앞단에 TLS 역방향 프록시가 없으면 '휴대폰 → 중계 서버' 구간이 평문 HTTP로 전송되어 토큰 노출 위험이 있으므로 일상적인 원격 접속에는 메시 VPN을 사용하세요.

</details>

<details>
<summary><strong>🛠️ 소스에서 클라이언트 빌드 및 기여하기</strong></summary>

<br/>

저장소 구조와 아키텍처 규칙은 [CLAUDE.md](CLAUDE.md)에 정리되어 있습니다.

- **Daemon**:
  ```bash
  cd daemon && pnpm install && pnpm dev
  # 커밋 전 타입 체크 및 단위 테스트 실행
  pnpm typecheck && pnpm test
  ```
- **Desktop (Electron + React)**:
  ```bash
  cd desktop && pnpm install && pnpm dev
  ```
  패키징 상세 안내는 [desktop/README.md](desktop/README.md)를 참고하세요.
- **Android (Kotlin + Jetpack Compose)**:
  ```bash
  cd android && ./gradlew :app:assembleAlphaDebug
  ```
  모듈 구성 및 서명 안내는 [android/README.md](android/README.md)를 참고하세요.
- **iOS (Swift + 네이티브 UIKit)**:
  ```bash
  cd ios
  xcodebuild -project paboot.xcodeproj -scheme paboot \
    -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO
  ```
  SwiftPM 모듈 및 `PabootCore` 테스트 안내는 [ios/README.md](ios/README.md)를 참고하세요.

</details>

<br/>

## 🔐 보안 및 권한 모델

셸 권한을 가진 에이전트를 원격으로 구동하는 것은 원격 코드 실행과 같으므로 paboot는 **기본 거부(Deny by Default)** 원칙을 따릅니다:

- **Bearer 인증 및 쿨다운**: `/health`와 공개 피어 핸드셰이크 엔드포인트를 제외한 모든 경로는 `~/.paboot/token`의 Bearer 토큰을 요구하며, 동일 출처의 반복 인증 실패 시 자동으로 쿨다운이 적용됩니다.
- **세션 단위 권한 승인**: 세션마다 `ask` / `acceptEdits` / `bypass`를 지정할 수 있습니다. `ask` 모드에서는 읽기 전용 허용 목록 명령만 자동 통과하고 파일 쓰기, 셸 변경, MCP 호출은 명시적 승인을 거치며 타임아웃 시 자동 거부됩니다.
- **워크스페이스 쓰기 경계**: 파일 쓰기는 워크스페이스 경계로 제한되며(OS 샌드박스는 아님), 모든 상태 데이터는 로컬 `~/.paboot`에 보관됩니다.

> ⚠️ **경고**: 데몬 포트를 공인 인터넷에 직접 노출하지 마세요(셸 권한이 있는 머신을 외부에 넘기는 것과 같습니다). 원격 접속에는 반드시 Tailscale, ZeroTier, WireGuard 같은 암호화 메시 네트워크를 사용하세요.

<br/>

## ⚠️ 면책 조항 및 라이선스

1. 본 프로젝트는 **[Apache-2.0](LICENSE)** 라이선스에 따라 어떠한 보증도 없이 "있는 그대로" 제공됩니다.
2. 에이전트는 로컬 파일 시스템과 셸에 접근할 수 있으므로 신뢰할 수 있는 환경에서만 본인의 책임하에 배포하고 관할 지역의 법규를 준수하시기 바랍니다.
