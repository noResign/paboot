<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/mascot-hero-dark.png">
    <img src="docs/media/mascot-hero.png" alt="paboot mascot" width="140">
  </picture>
</p>

<h1 align="center">paboot</h1>

<h3 align="center">自分のマシンで育てるパーソナルエージェントと AI 閣僚団</h3>

<p align="center">
  モデルが変わっても、記憶はローカルに残る —— 立場の異なる参謀と「閣僚会議」で議論を深め、<br/>
  あらゆるローカルランタイムを駆動し、招待リンク 1 つで友人のエージェントも同じルームに招いて協働できます。
</p>

<p align="center">
  <a href="https://github.com/noResign/paboot/releases/latest"><img src="https://img.shields.io/github/v/release/noResign/paboot?color=0E9F86&cacheSeconds=3600" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/@noresign/paboot"><img src="https://img.shields.io/npm/v/@noresign/paboot?color=0E9F86" alt="npm"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20iOS%20%C2%B7%20Android-0E9F86" alt="Platforms">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0E9F86" alt="License"></a>
</p>

<p align="center">
  <a href="#quick-start">🚀 クイックスタート</a> &nbsp;·&nbsp;
  <a href="https://github.com/noResign/paboot/releases">💻 ダウンロード</a> &nbsp;·&nbsp;
  <a href="daemon/docs/daemon.md">📖 ドキュメント</a> &nbsp;·&nbsp;
  <a href="desktop/README.md">🖥️ デスクトップ</a> &nbsp;·&nbsp;
  <a href="android/README.md">📱 Android</a> &nbsp;·&nbsp;
  <a href="ios/README.md">🍎 iOS</a>
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">中文</a> | <strong>日本語</strong> | <a href="README.ko.md">한국어</a>
</p>

<br/>

<!-- TODO: desktop.png を「閣僚会議 / マルチアシスタント・ルーム」の鮮明な実機高解像度スクリーンショットまたは 10〜15 秒の GIF に差し替えてください（AI モックアップによる文字潰れを回避） -->
<p align="center">
  <img src="docs/media/desktop.png" alt="paboot デスクトップとモバイル" width="900">
</p>

<p align="center"><em>1 つのローカル・パーソナルエージェント：デスクトップで高度な編成 · スマホでストリーミング継続とツール承認 · データは 100% <code>~/.paboot</code> に保存</em></p>

<br/>

## ✨ なぜ paboot なのか？

日常の相談は ChatGPT、コーディングは Claude Code、調べ物は別のツール……と使い分けるうちに、**「あなたが誰か」という記憶は複数のクラウドや揮発するターミナルに分断**され、ツールを変えるたびに自己紹介をやり直すことになります。さらに重要な意思決定では、単一の LLM はユーザーに迎合しがちです。

**paboot** はあなたのコンピュータ上で常駐デーモン（Daemon）を動かし、3 つの層を 1 つのパーソナルハブに統合します：

1. **🧠 ローカル記憶を基盤に（Memory &amp; Knowledge）**：事実・好み・人間関係・未完了タスク・検証可能な Markdown ナレッジを自分のマシンに蓄積。モデルや CLI を乗り換えても文脈を失いません。
2. **🏛️ 私設「AI 閣僚団」とルーム協働（Cabinet &amp; Rooms）**：1 対 1 のチャットを超え、`@メンション` で複数の専任アシスタントを動かすルームや、立場の異なる参謀が徹底討論してから計画に落とし込む**「閣僚会議」**を開催できます。
3. **🤝 マシンを越えたエージェント協働（Peer Sharing）**：招待リンクを送るだけで、友人や別サーバー上の paboot アシスタントを自分のルームに招き、それぞれの計算資源と権限境界を保ったまま協働できます。

```mermaid
flowchart LR
  Clients["📱 iOS / Android<br/>🖥️ macOS / Win / Linux"] <-->|"HTTP + SSE<br/>切断後も継続 · リモート承認"| Daemon["🏠 あなたのマシン (~/.paboot)<br/>長期メモリ · 検証可能ナレッジ · ルームと閣僚会議"]
  Daemon --> Runtimes["⚡ 組み込みエージェント (API キーのみ)<br/>Claude Code · Codex · DeepSeek · Antigravity"]
  Daemon <-->|"招待リンクで直結"| Peer["🤝 友人や別マシンの<br/>paboot エージェント"]
```

- **100% ローカルデータ主権**：オープンソース、アカウント登録不要、データ収集ゼロ。SQLite・メモリ・ナレッジ・トークンはすべて自分のディスク上に留まります。
- **すぐ使えてエンジン非依存**：プロセス内の**組み込みエージェント**（任意のモデル API キーだけで動作）を標準搭載しつつ、ローカルの **Claude Code**、**Codex**、**DeepSeek Harness**、**Antigravity** もそのまま駆動できます。

<br/>

## 🧠 第 1 幕 · モデルは変わっても、記憶はローカルに残る

永続的な記憶がなければ、エージェントは使い捨ての道具にすぎません。paboot は特定のモデルプロバイダーに縛られないメモリ・ナレッジ層を `~/.paboot` に構築します：

- **長期メモリの自動抽出と競合解決**：パーソナルスペース（および有効化した開発ワークスペース）の会話から**事実・好み・人間関係・プロファイル・未完了タスク（Open Loops）**を自動抽出。重複排除・矛盾の裁定・エンティティ統合を経てトークン予算内でコンテキストに注入し、オンデマンド検索も可能です。
- **確認・修正・完全な忘却が可能**：文脈の混線を防ぐため、パーソナルスペースではデフォルト ON、コード用ワークスペースではデフォルト OFF。タイムライン閲覧や手動修正に加え、削除時はトゥームストーン（墓標）を記録し過去の会話から再抽出されるのを防ぎます。詳細は [memory ドキュメント](daemon/docs/memory.md) を参照してください。
- **ファイルが唯一の真実であるナレッジベース**：Markdown ファイルと `.meta.json`（出典・レビュー状態・ハッシュ）で検証可能なナレッジを構成。確認済み（Confirmed）項目は軽量ポインタとして注入され、本文は必要時に読み込まれます。Zip エクスポートにも対応。詳細は [knowledge ドキュメント](daemon/docs/knowledge.md) を参照してください。

<br/>

## 🏛️ 第 2 幕 · イエスマン AI を卒業する：「閣僚会議」とルーム

### 閣僚会議 — あなた専用の AI シンクタンク

アーキテクチャ刷新、プロダクト方針の比較、人生の大きな計画など、アイデアを閣僚会議に投げてください。デーモンが**意図的に対立する立場を持つ 2〜5 名の読み取り専用アドバイザー（閣僚）**を起案し、**進行役（議長）**が 4 段階の構造化討議を進めます：

```mermaid
flowchart LR
  S1["1. 調査 Survey<br/>進行役がワークスペースを調査<br/>事実と制約を整理"] --> S2["2. 独立提案 Diverge<br/>他者の案を見ずに<br/>独立してルートを提案"]
  S2 --> S3["3. 相互評価 Critique<br/>互いの案を読み<br/>2〜3 ラウンド議論・改訂"]
  S3 --> S4["4. 収束 Synthesize<br/>重要な対立点を残したまま<br/>段階的な実装計画を保存"]
```

- **議論からそのまま実装へ**：収束した実装計画（推奨ルートと代替案のトレードオフを含む）はワークスペースのナレッジベースに保存され、ワンクリックで実装セッションに引き継げます。
- **会議中の介入と再利用可能な参謀団**：会議の途中で追加要件をキューに入れたり、ラウンド延長・早期収束を指示したりできます。優秀なアドバイザーはワークスペースのテンプレートとして保存し、次回の会議で再利用できます（デスクトップ対応、詳細は [panels ドキュメント](daemon/docs/panels.md)）。

### マルチアシスタント・グループチャット（Rooms）

- **1 セッション＝1 ルーム**：ワークスペースごとにランタイム・モデル・ペルソナ・読み取り専用制約が異なる複数のアシスタントを定義可能（競合防止のため、1 ルーム内の書き込み可能エージェントは最大 1 つ）。
- **`@` による柔軟な並行ディスパッチ**：`@名前` で指名、`@all` で全員へブロードキャスト、メンションなしならリードエージェントが応答。同一ターンの複数エージェントは並行実行され、同一エージェント宛てのタスクは直列にキューされます。

<br/>

## 🤝 第 3 幕 · 単一マシンの孤島を越える：マシン間エージェント協働

多くのマルチエージェントツールは 1 台の PC 内で自問自答するだけですが、paboot は異なるマシンや異なるユーザーのエージェント同士をつなぎます：

- **招待リンク 1 つでルームに合流**：自分の専任アシスタントを招待リンクで共有すれば、友人（または自分のリモート開発機・サーバー）のセッションルームから直接 `@アシスタント名` で呼び出して協働できます。
- **計算資源と権限境界の独立**：招かれたリモートエージェントは持ち主のマシン上で、その持ち主の認証情報とコンテキストを使って動作します。未承認アクセスはデフォルト拒否され、組み込みの読み取り専用共有ではワークスペース・機密ファイル境界を強制しシェルをマウントしません。

<br/>

## ⚡ 実行基盤：全ランタイム対応 × ネイティブ 3 クライアント

### 1. CLI 不要の組み込みエージェント + 主要外部コーディング CLI

| ランタイム | 実行場所 | 要件と特徴 |
| :--- | :--- | :--- |
| **組み込みエージェント（標準）** | Daemon プロセス内 | **外部 CLI 不要** — Anthropic / OpenAI / DeepSeek または任意の OpenAI 互換 API キーだけで動作。`Read`/`Write`/`Edit`/`Grep`/`Glob`、`Bash`、`WebSearch`/`WebFetch`、`AskUserQuestion`、`TodoWrite`、stdio MCP サーバー、`SKILL.md` スキル、画像入力を内蔵 |
| **Claude Code** | ローカル外部 CLI | ローカルの `claude` ログイン状態とネイティブツールチェーンを活用 |
| **Codex** | ローカル外部 CLI | `codex app-server` JSON-RPC 経由で駆動 |
| **DeepSeek Harness** | ローカル外部 CLI | `dsh acp` JSON-RPC 経由で駆動 |
| **Antigravity** | ローカル外部 CLI | `agy acp` JSON-RPC 経由で駆動 |

### 2. ネイティブ Desktop・iOS・Android クライアント

3 クライアントすべてがネイティブ実装（Web ラッパーではありません）で、`daemon/src/types/api.ts` の通信契約と `docs/ui/` のデザインシステムを共有しています：

- **切断に強い実行モデル**：エージェントの実行とクライアント接続を分離。スマホの画面ロック、アプリ切り替え、エレベーターでの通信断でもマシン上の作業は止まらず、再接続で即座にストリームに復帰します。
- **スマホからのリアルタイム権限承認**：セッションごとに `ask` / `acceptEdits` / `bypass` を設定可能。`ask` モードではファイル書き込み、許可リスト外の Bash、MCP 呼び出しをスマホやデスクトップへ即座に通知し、タイムアウト時は自動拒否します。
- **非破壊 Git Diff と定期タスク**：Git の index や `HEAD` に一切触れずにスマホからディレクトリツリーや変更 diff を確認可能。自然言語で AI に cron タスクを作成させ、デーモン内で定期実行できます。

| セッション一覧 | ストリーミング会話 | 新規セッション | ファイル &amp; Diff | ワークスペース | 設定 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| <img src="docs/media/session_dir.jpg" width="135" alt="セッション一覧"> | <img src="docs/media/session.jpg" width="135" alt="会話"> | <img src="docs/media/create_session.jpg" width="135" alt="新規セッション"> | <img src="docs/media/file_full.jpg" width="135" alt="ファイルと diff"> | <img src="docs/media/workspace_manage.jpg" width="135" alt="ワークスペース"> | <img src="docs/media/setting.jpg" width="135" alt="設定"> |

<br/>

<a id="quick-start"></a>

## 🚀 30 秒クイックスタート

### 方法 1：デスクトップアプリ（推奨 · Node / CLI の事前構築不要）

**[GitHub Releases](https://github.com/noResign/paboot/releases)** からお使いの OS（macOS / Windows / Linux）向けインストーラーをダウンロードして起動します：

1. **Node.js や外部 CLI は不要**：デスクトップアプリはデーモンランタイムを内蔵しており、起動中のデーモンがなければバックグラウンドで自動起動します。
2. **API キーを入れてすぐ開始**：設定画面で任意のモデル API キーを入力すれば組み込みエージェントがすぐ使えます。ローカルにインストール済みの Claude Code / Codex / DeepSeek / Antigravity も自動検出されます。
3. **スマホからも同時接続**：同じ LAN 内の iOS / Android アプリから、デスクトップ画面に表示される LAN アドレスと `~/.paboot/token` を使って同じデーモンに接続できます。

### 方法 2：スタンドアロン Daemon（常時稼働マシン / サーバー + スマホ接続）

**Node.js `>= 24.9`** が必要です（標準 `node:sqlite` を使用するためネイティブアドオンのビルドは不要）：

```bash
npm install -g @noresign/paboot

# 組み込みのパーソナルスペース（~/.paboot/spaces/life/workspace）で起動
paboot

# またはプロジェクトディレクトリを指定して起動
paboot --workspace /path/to/your/project
```

- 認証トークンは `~/.paboot/token` に永続化されます（ファイルを削除するとローテーション、`--token` で独自指定も可能）。
- 全フラグ、環境変数、HTTP/SSE API の詳細は [daemon/README.md](daemon/README.md) を参照してください。

---

<details>
<summary><strong>🔌 オプション：ローカルの Claude Code / Codex / DeepSeek Harness / Antigravity を接続する</strong></summary>

<br/>

外部エージェント CLI は**デーモンを実行するマシン上**にインストール・認証してください。起動時に自動検出されます：

- **Claude Code**：[公式ドキュメント](https://code.claude.com/docs) に従いインストール後、`claude auth login` を実行
- **Codex CLI**：[公式ドキュメント](https://developers.openai.com/codex/cli) に従いインストール後、`codex login` を実行
- **DeepSeek Harness**：`npm install -g @deepseek-ai/dsh` を実行し、環境変数 `DEEPSEEK_API_KEY` または `dsh web` の **Settings → Models** で認証情報を設定
- **Antigravity CLI**：[公式ドキュメント](https://antigravity.google/docs/cli/reference) に従いインストール（`curl -fsSL https://antigravity.google/cli/install.sh | bash` または `brew install --cask antigravity-cli`）後、`agy`（または `agy acp --login`）でサインイン

</details>

<details>
<summary><strong>🐳 Docker でサーバーや NAS にデプロイする</strong></summary>

<br/>

```bash
cd daemon
PABOOT_UID=$(id -u) PABOOT_GID=$(id -g) docker compose up -d --build

# 生成された認証トークンを確認
docker exec paboot cat /home/paboot/.paboot/token

# 組み込みエージェントはすぐ利用可能。外部 CLI が必要な場合はコンテナ内に追加インストール：
docker exec -it paboot npm i -g @anthropic-ai/claude-code
docker compose restart daemon
```

ホストディレクトリのマウントや公開手順の詳細は [daemon/docs/docker.md](daemon/docs/docker.md) および [docker-compose.yml](daemon/docker-compose.yml) を参照してください。

</details>

<details>
<summary><strong>🌐 外出先からのリモート接続（Tailscale / WireGuard 推奨）</strong></summary>

<br/>

デフォルトではデーモンは LAN 内のみをリッスンします。外出先のスマホから自宅や職場のマシンへ接続する場合：

1. **メッシュ VPN（推奨 —— エンドツーエンド暗号化、ポート開放・証明書管理不要）**
   - コンピュータとスマホを同じ **Tailscale**、**ZeroTier**、または **WireGuard** ネットワークに参加させます。
   - デーモン側の設定変更なしで、仮想 IP とポートを指定するだけでそのまま接続できます。
2. **SSH リバーストンネル（一時的な個人利用のみ）**
   - `ssh -N -R` で中継する場合、TLS リバースプロキシを置かない限り「スマホ → 中継サーバー」間が平文 HTTP となりトークン漏洩リスクがあるため、日常利用にはメッシュ VPN を推奨します。

</details>

<details>
<summary><strong>🛠️ ソースからクライアントをビルド &amp; 開発に参加する</strong></summary>

<br/>

リポジトリ構成とアーキテクチャ境界は [CLAUDE.md](CLAUDE.md) に記載されています。

- **Daemon**：
  ```bash
  cd daemon && pnpm install && pnpm dev
  # コミット前に型チェックと単体テストを実行
  pnpm typecheck && pnpm test
  ```
- **Desktop（Electron + React）**：
  ```bash
  cd desktop && pnpm install && pnpm dev
  ```
  詳細は [desktop/README.md](desktop/README.md) を参照してください。
- **Android（Kotlin + Jetpack Compose）**：
  ```bash
  cd android && ./gradlew :app:assembleAlphaDebug
  ```
  詳細は [android/README.md](android/README.md) を参照してください。
- **iOS（Swift + ネイティブ UIKit）**：
  ```bash
  cd ios
  xcodebuild -project paboot.xcodeproj -scheme paboot \
    -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO
  ```
  詳細は [ios/README.md](ios/README.md) を参照してください。

</details>

<br/>

## 🔐 セキュリティと権限モデル

シェル権限を持つエージェントをリモート駆動することは実質的にリモートコード実行に相当するため、paboot は**デフォルト拒否（Deny by Default）**を徹底しています：

- **Bearer 認証とクールダウン**：`/health` と公開ピアハンドシェイク以外の全ルートで `~/.paboot/token` の Bearer トークンを要求し、同一送信元からの連続失敗にはレート制限クールダウンを適用します。
- **セッション単位の承認モード**：セッションごとに `ask` / `acceptEdits` / `bypass` を選択可能。`ask` では読み取り専用許可リストのコマンドのみ自動許可し、ファイル書き込み・シェル変更・MCP 呼び出しは明示承認を必須としタイムアウトで自動拒否します。
- **ワークスペース書き込み境界**：変更操作はワークスペース境界に制約され（OS サンドボックスではありません）、すべてのデータはローカルの `~/.paboot` に保存されます。

> ⚠️ **警告**：デーモンのポートを直接インターネットに公開しないでください（シェル付きマシンを第三者に渡すのと同じです）。リモートアクセスには必ず Tailscale / ZeroTier / WireGuard などの暗号化メッシュネットワークを使用してください。

<br/>

## ⚠️ 免責事項とライセンス

1. 本プロジェクトは **[Apache-2.0](LICENSE)** ライセンスの下、無保証の「現状有姿」で提供されます。
2. エージェントはローカルファイルシステムとシェルにアクセス可能です。信頼できる環境でのみ自己責任で運用し、お住まいの地域の法令を遵守してください。
