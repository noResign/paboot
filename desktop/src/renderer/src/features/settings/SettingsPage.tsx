import { useEffect, useState } from 'react';
import { useConnection } from '../../store/connection';
import { useAppearance, ZOOM_MAX, ZOOM_MIN, RAIL_MIN, RAIL_MAX, type ThemePreference } from '../../store/appearance';
import { WorkspaceSection } from '../workspaces/WorkspaceSection';
import { AgentSection } from './AgentSection';
import { McpSkillSection } from './McpSkillSection';
import { PreferencesSection } from './PreferencesSection';
import { ProviderSection } from './ProviderSection';
import { SKINS } from '../../ui/skins';
import { modLabel } from '../../shortcuts/shortcuts';
import { IS_MAC } from '../../ui/platform';
import { Icon } from '../../ui/Icon';
import type { AppInfo, AppPrefs, ManagedDaemonStatus } from '../../../../shared/ipc';

const THEME_LABEL: Record<ThemePreference, string> = { light: '浅色', dark: '深色', system: '跟随系统' };
/** Nothing about the host leaks until the eye is clicked. */
const HIDDEN_ADDRESS = '••••••••';

/** Who started the daemon holding `~/.paboot` — labelling only, not a permission. */
const PROVENANCE_LABEL: Record<ManagedDaemonStatus['provenance'] & string, string> = {
  app: '本应用启动',
  systemd: 'systemd 托管',
  manual: '手动启动',
};

/** 小节导航的顺序与命名沿用 `docs/local/pages/settings.md` §6.7。 */
export type SettingsSection =
  | 'connection'
  | 'workspaces'
  | 'agents'
  | 'mcpskills'
  | 'providers'
  | 'preferences'
  | 'notifications'
  | 'appearance'
  | 'about';

const SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: 'connection', label: '连接' },
  { id: 'workspaces', label: '工作区' },
  { id: 'agents', label: 'Bots' },
  { id: 'mcpskills', label: 'MCP & 技能' },
  { id: 'providers', label: '模型' },
  { id: 'preferences', label: '默认偏好' },
  { id: 'notifications', label: '通知' },
  { id: 'appearance', label: '外观' },
  { id: 'about', label: '关于' },
];

/**
 * Desktop settings is 左栏小节导航 + 右栏内容, not one long column (§6.7) —
 * the phone uses tabs; a desktop page has the height for a section rail.
 */
export function SettingsPage({
  section,
  onSectionChange,
  currentWorkspaceId,
}: {
  section: SettingsSection;
  onSectionChange(next: SettingsSection): void;
  currentWorkspaceId: string | null;
}) {
  const view = useConnection((state) => state.views.find((item) => item.id === state.activeId) ?? null);
  const probe = useConnection((state) => state.probe);
  const probeNow = useConnection((state) => state.probeNow);
  const refreshViews = useConnection((state) => state.refreshViews);
  const disconnectAll = useConnection((state) => state.disconnectAll);

  const theme = useAppearance((state) => state.theme);
  const skin = useAppearance((state) => state.skin);
  const zoom = useAppearance((state) => state.zoom);
  const railWidth = useAppearance((state) => state.railWidth);
  const setTheme = useAppearance((state) => state.setTheme);
  const setSkin = useAppearance((state) => state.setSkin);
  const setZoom = useAppearance((state) => state.setZoom);
  const setRailWidth = useAppearance((state) => state.setRailWidth);

  const [info, setInfo] = useState<AppInfo | null>(null);
  const [prefs, setPrefs] = useState<AppPrefs | null>(null);
  const [daemon, setDaemon] = useState<ManagedDaemonStatus | null>(null);
  const [daemonBusy, setDaemonBusy] = useState(false);
  /** Why the last start/stop attempt failed — a dead-looking button otherwise. */
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenConfirm, setTokenConfirm] = useState(false);
  const [tokenResult, setTokenResult] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  // The server address is fully hidden by default; the eye reveals it.
  const [showAddress, setShowAddress] = useState(false);
  // The active connection's token, fetched only when the eye is pressed.
  const [tokenRevealed, setTokenRevealed] = useState(false);
  const [tokenValue, setTokenValue] = useState<string | null>(null);
  const [tokenRevealError, setTokenRevealError] = useState<string | null>(null);
  // The daemon token editor stays collapsed behind a 「修改 token」 button.
  const [tokenEditing, setTokenEditing] = useState(false);
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    setTokenRevealed(false);
    setTokenValue(null);
    setTokenRevealError(null);
    setTokenEditing(false);
  }, [view?.id, section]);

  useEffect(() => {
    void window.paboot.appInfo().then(setInfo);
    void window.paboot.prefsGet().then(setPrefs);
  }, []);

  async function updatePrefs(patch: Partial<AppPrefs>): Promise<void> {
    setPrefs(await window.paboot.prefsSet(patch));
  }

  async function refreshManaged(): Promise<void> {
    setDaemon(await window.paboot.daemonStatus());
    // The boot probe runs *before* an app-started daemon exists, so its `found`
    // is null; the address block reads `probe.found`, so re-probe here — this
    // also catches a daemon started from this page or by someone else.
    // Starting/stopping the local daemon flips our own connection with it, so
    // the shell has to re-read whether it still has a host to show.
    await Promise.all([probeNow(), refreshViews()]);
  }

  // Only while the connection section is on screen: the daemon status probes
  // run here, not from a page the user is not looking at.
  useEffect(() => {
    if (section === 'connection') void refreshManaged();
  }, [section]);

  async function toggleTokenVisibility(): Promise<void> {
    if (tokenRevealed) {
      setTokenRevealed(false);
      setTokenRevealError(null);
      return;
    }
    try {
      const res = await window.paboot.daemonRevealToken();
      setTokenValue(res.token);
      setTokenRevealed(true);
      setTokenRevealError(null);
    } catch {
      // A renderer-only hot update keeps the old preload, which lacks the IPC.
      setTokenRevealError('读取本地 token 失败；如果刚改过代码，请重启桌面端再试。');
    }
  }

  function toggleTokenEditor(): void {
    const next = !tokenEditing;
    setTokenEditing(next);
    if (!next) {
      setTokenInput('');
      setTokenConfirm(false);
    }
  }

  async function stopManaged(): Promise<void> {
    setDaemonBusy(true);
    setDaemonError(null);
    const res = await window.paboot.daemonStop();
    setDaemonBusy(false);
    if (!res.ok) setDaemonError(res.message);
    await refreshManaged();
  }

  /**
   * Start a daemon of our own from here — same as the connect page's flow, and
   * deliberately not `systemctl start`: one the app starts is the app's, so it is
   * fully manageable (restart, 改 token) afterwards.
   */
  async function startManaged(): Promise<void> {
    setDaemonBusy(true);
    setDaemonError(null);
    const res = await window.paboot.daemonStart({ port: 0 });
    setDaemonBusy(false);
    if (!res.ok) setDaemonError(res.message);
    await refreshManaged();
  }

  /**
   * Replace the managed daemon's token. When the daemon is running this restarts
   * it, so the first click only warns about the disruption and the second commits.
   */
  async function changeToken(): Promise<void> {
    // Only warn about the disruption when we will actually restart it.
    if (daemon?.running && daemon.restartable && !tokenConfirm) {
      setTokenConfirm(true);
      return;
    }
    setTokenBusy(true);
    setTokenConfirm(false);
    setTokenError(null);
    const res = await window.paboot.daemonSetToken(tokenInput.trim() || undefined);
    setTokenBusy(false);
    if (!res.ok) {
      setTokenError(res.message);
      return;
    }
    setTokenResult(res.token);
    setTokenInput('');
    setTokenEditing(false);
    setTokenRevealed(false);
    setTokenValue(null);
    await refreshManaged();
  }

  const found = probe?.found ?? null;
  // The scheme is noise in a settings row; host:port is what another device types.
  const address = view?.baseUrl ? view.baseUrl.replace(/^https?:\/\//, '') : (view?.host ?? null);

  return (
    <div className="settings">
      <div className="settings-head">
        <span className="title">设置</span>
      </div>

      <div className="settings-split">
        <nav className="snav">
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              className={`snav-item${item.id === section ? ' active' : ''}`}
              onClick={() => onSectionChange(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="pane">
          <div className="scard">
            {section === 'connection' && (
              <section className="settings-section">
                <div className="section-head">
                  <h3>连接</h3>
                  <button className="btn danger" onClick={() => void disconnectAll()}>
                    断开全部连接
                  </button>
                </div>
                <dl className="kv">
                  <dt>服务器</dt>
                  <dd className="mono">
                    {address ? (
                      <span className="kv-inline">
                        <span>{showAddress ? address : HIDDEN_ADDRESS}</span>
                        <button
                          className="icon-btn"
                          title={showAddress ? '隐藏地址' : '显示地址'}
                          aria-label={showAddress ? '隐藏地址' : '显示地址'}
                          aria-pressed={showAddress}
                          onClick={() => setShowAddress((value) => !value)}
                        >
                          <Icon name={showAddress ? 'eye-off' : 'eye'} size={14} />
                        </button>
                      </span>
                    ) : (
                      '未连接'
                    )}
                  </dd>
                  <dt>名称</dt>
                  <dd>
                    {!view ? (
                      '未配置'
                    ) : renaming ? (
                      <input
                        className="kv-edit"
                        autoFocus
                        defaultValue={view.name ?? ''}
                        maxLength={80}
                        placeholder="未命名"
                        aria-label="连接名称"
                        onBlur={(event) => {
                          setRenaming(false);
                          const next = event.target.value.trim();
                          if (next === (view.name ?? '')) return;
                          void window.paboot.connRename(view.id, next || null).then(() => refreshViews());
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') setRenaming(false);
                        }}
                      />
                    ) : (
                      <span className="kv-inline">
                        <span>{view.name?.trim() || '未命名'}</span>
                        <button
                          className="icon-btn"
                          title="修改名称"
                          aria-label="修改名称"
                          onClick={() => setRenaming(true)}
                        >
                          <Icon name="pencil" size={14} />
                        </button>
                      </span>
                    )}
                  </dd>
                </dl>

                <div className="section-head" style={{ marginTop: 20 }}>
                  <h3>本地 daemon</h3>
                  <div className="section-head-actions">
                    <button className="btn tiny" onClick={() => void refreshManaged()}>
                      刷新
                    </button>
                    {daemon?.running && (
                      <button className="btn tiny danger" disabled={daemonBusy} onClick={() => void stopManaged()}>
                        {daemonBusy ? '停止中…' : '停止'}
                      </button>
                    )}
                  </div>
                </div>
                {found ? (
                  <dl className="kv">
                    <dt>状态</dt>
                    <dd>
                      {daemon?.running === false
                        ? '○ 未运行'
                        : `● 运行中 · v${found.version}${
                            daemon?.pid ? ` · pid ${daemon.pid}` : ''
                          }${daemon?.provenance ? ` · ${PROVENANCE_LABEL[daemon.provenance]}` : ''}`}
                      {daemonError && <div className="error-text">{daemonError}</div>}
                    </dd>
                    <dt>Token</dt>
                    <dd>
                      <span className="token-inline">
                        <span className="mono">
                          {tokenRevealed ? tokenValue ?? '—' : '••••••••'}
                        </span>
                        <button
                          className="icon-btn"
                          title={tokenRevealed ? '隐藏 token' : '显示 token'}
                          aria-label={tokenRevealed ? '隐藏 token' : '显示 token'}
                          aria-pressed={tokenRevealed}
                          onClick={() => void toggleTokenVisibility()}
                        >
                          <Icon name={tokenRevealed ? 'eye-off' : 'eye'} size={14} />
                        </button>
                        <button className="btn tiny" onClick={toggleTokenEditor}>
                          {tokenEditing ? '取消' : '修改 token'}
                        </button>
                      </span>
                      {tokenRevealError && <div className="error-text">{tokenRevealError}</div>}
                      {found.tokenSource && found.tokenSource !== 'file' && (
                        <div className="hint">
                          daemon 的 token 来源是 {found.tokenSource}；这里显示的是 ~/.paboot/token，
                          可能不是它实际在用的值。
                        </div>
                      )}
                    </dd>
                    <dt>局域网地址</dt>
                    <dd className="mono">
                      {/* The dial address is always loopback — useless to the phone, so
                          it is never shown. What matters is whether the LAN can reach it. */}
                      {!daemon
                        ? '—'
                        : daemon.lanAddresses.length
                          ? daemon.lanAddresses.join('　')
                          : daemon.bindHost === null
                            ? '未知（这台 daemon 没报告绑定地址）'
                            : '仅本机（未开放给局域网）'}
                    </dd>
                    <dt>数据目录</dt>
                    <dd className="mono">{found.dataDir ?? '—'}</dd>
                  </dl>
                ) : (
                  <div className="hint" style={{ marginTop: 0 }}>
                    候选表里没有找到本地 daemon（不代表它没在跑）。已试过：
                    <ul className="tried mono">
                      {(probe?.tried ?? []).map((entry) => (
                        <li key={entry}>{entry}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="hint">
                  本机只有一台 daemon（数据目录固定，由它自己的锁保证独占），所以不论谁启动的，
                  都能在这里刷新和停止。
                  {daemon?.provenance === 'systemd' &&
                    ' 它由 systemd 托管，启停会走 systemctl --user，停止后要重新起来得用 systemctl --user start paboot。'}
                </div>
                {tokenEditing && (
                  <div className="field">
                    <input
                      id="daemon-token"
                      className="mono"
                      placeholder="留空 = 随机生成；也可粘贴自定义值"
                      value={tokenInput}
                      onChange={(event) => {
                        setTokenInput(event.target.value);
                        setTokenConfirm(false);
                      }}
                      autoComplete="off"
                    />
                    <div className="settings-actions">
                      <button className="btn primary" disabled={tokenBusy} onClick={() => void changeToken()}>
                        {tokenBusy
                          ? '处理中…'
                          : tokenConfirm
                            ? '确认：会重启 daemon、断开手机'
                            : daemon?.running && daemon.restartable
                              ? '保存并重启'
                              : '保存'}
                      </button>
                    </div>
                    <div className="hint">
                      daemon 只在启动时读 token，所以保存后会重启它——<b>正在跑的任务会被中断</b>。
                      改 token 等于换掉远程 shell 的钥匙。
                      {daemon?.provenance === 'systemd' ? '这台由 systemd 托管，重启会走 systemctl --user。' : ''}
                      {daemon && !daemon.restartable
                        ? '这台本应用没法替你重启（不是它启动的，或已经不知道它当初的启动命令），所以只写文件——需要你手动重启，新 token 才生效。'
                        : ''}
                    </div>
                  </div>
                )}
                {tokenError && <div className="error-text">{tokenError}</div>}
                {tokenResult && (
                  <div className="hint">
                    新 token：<span className="mono">{tokenResult}</span>
                    <br />
                    手机与其它连接已失效，请用这个 token 重新连接。
                  </div>
                )}
                {!daemon?.running && (
                  <div className="field">
                    <div className="settings-actions">
                      <button className="btn primary" disabled={daemonBusy} onClick={() => void startManaged()}>
                        {daemonBusy ? '启动中…' : '启动本地 daemon'}
                      </button>
                    </div>
                    <div className="hint">
                      默认落在内置「个人空间」工作区，启动后可在「工作区」里添加自己的项目目录。端口在
                      4780–4789 里自动挑空闲的，绑
                      <span className="mono"> 0.0.0.0</span>，同一局域网可连（仍需 token；明文 HTTP，请勿暴露到公网）。
                      {daemon?.systemd &&
                        ' 这台机器装了 systemd 单元 paboot.service——从这里启动的归本应用管（可重启/改 token），不会去动那个单元。'}
                    </div>
                  </div>
                )}
                <div className="field">
                  <label>启动应用时，本地 daemon</label>
                  <div className="mode-picker">
                    {(
                      [
                        { value: true, title: '自动启动', desc: '没有运行中的本地 daemon 时自动拉起' },
                        { value: false, title: '只连接已有的', desc: '不自动启动；没有就停在连接页' },
                      ] as const
                    ).map((option) => (
                      <button
                        key={String(option.value)}
                        className={`mode-option${option.value === (prefs?.autoStartDaemon ?? true) ? ' active' : ''}`}
                        disabled={!prefs}
                        onClick={() => void updatePrefs({ autoStartDaemon: option.value })}
                      >
                        <b>{option.title}</b>
                        <span>{option.desc}</span>
                      </button>
                    ))}
                  </div>
                  <div className="hint">
                    已保存 / 已在运行的连接总是优先；这个开关只决定「本机没有 daemon 时」是否自动拉起，
                    不会覆盖上次选中的远程主机。
                  </div>
                </div>
                <div className="field">
                  <label>退出应用时，本地 daemon</label>
                  <div className="mode-picker">
                    {(
                      [
                        { value: 'ask', title: '每次询问', desc: '退出时弹一次确认' },
                        { value: 'stop', title: '一并停止', desc: '不留后台进程（含 systemd 托管的）' },
                        { value: 'keep', title: '保留', desc: '手机与其它电脑仍可连接' },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.value}
                        className={`mode-option${option.value === prefs?.daemonOnQuit ? ' active' : ''}`}
                        disabled={!prefs}
                        onClick={() => void updatePrefs({ daemonOnQuit: option.value })}
                      >
                        <b>{option.title}</b>
                        <span>{option.desc}</span>
                      </button>
                    ))}
                  </div>
                  <div className="hint">
                    只管<b>本应用启动的</b> daemon；附着来的（systemd、手动起的）一律不碰。
                  </div>
                </div>
              </section>
            )}

            {section === 'workspaces' && <WorkspaceSection />}
            {section === 'agents' && <AgentSection currentWorkspaceId={currentWorkspaceId} />}
            {section === 'mcpskills' && <McpSkillSection currentWorkspaceId={currentWorkspaceId} />}

            {section === 'providers' && <ProviderSection />}
            {section === 'preferences' && <PreferencesSection />}

            {section === 'notifications' && (
              <section className="settings-section">
                <h3>通知</h3>
                <div className="field">
                  <label>桌面通知</label>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={prefs?.desktopNotifications ?? true}
                      disabled={!prefs}
                      onChange={(event) => void updatePrefs({ desktopNotifications: event.target.checked })}
                    />
                    <span>
                      任务需要审批、或运行结束时弹系统通知（仅当你没在看那个会话时）。
                      审批已决会撤掉对应通知；通知不带「允许/拒绝」按钮，点一下进入会话。
                    </span>
                  </label>
                </div>
                <div className="field">
                  <label>关闭窗口时</label>
                  <div className="mode-picker">
                    {(
                      [
                        { value: 'tray', title: '最小化到托盘', desc: '应用继续常驻，任务照跑，通知还能弹' },
                        { value: 'quit', title: '退出应用', desc: '窗口关掉即退出（任务在 daemon 上，不受影响）' },
                        { value: 'ask', title: '每次询问', desc: '关闭时弹一次选择，可勾选记住' },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.value}
                        className={`mode-option${option.value === prefs?.closeBehavior ? ' active' : ''}`}
                        disabled={!prefs}
                        onClick={() => void updatePrefs({ closeBehavior: option.value })}
                      >
                        <b>{option.title}</b>
                        <span>{option.desc}</span>
                      </button>
                    ))}
                  </div>
                  <div className="hint">
                    「关闭窗口」不等于「退出应用」：任务在 daemon 上执行，关掉窗口不会中断它们。
                  </div>
                </div>
              </section>
            )}

            {section === 'appearance' && (
              <section className="settings-section">
                <h3>外观</h3>
                <div className="field">
                  <label>主题</label>
                  <div className="mode-picker">
                    {(['light', 'dark', 'system'] as ThemePreference[]).map((option) => (
                      <button
                        key={option}
                        className={`mode-option${option === theme ? ' active' : ''}`}
                        onClick={() => setTheme(option)}
                      >
                        <b>{THEME_LABEL[option]}</b>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <label>皮肤</label>
                  <div className="mode-picker">
                    {SKINS.map((option) => (
                      <button
                        key={option.id}
                        className={`mode-option${option.id === skin ? ' active' : ''}`}
                        onClick={() => setSkin(option.id)}
                      >
                        <b>{option.label}</b>
                      </button>
                    ))}
                  </div>
                  <div className="hint">
                    皮肤在光/暗之外再叠一层动效（背景、鼠标波纹）。系统开启「减少动态效果」时会自动关闭，
                    窗口切到后台也会暂停。
                  </div>
                </div>
                <div className="field">
                  <label>界面缩放（{zoom}%，{modLabel(IS_MAC)}+/−/0）</label>
                  <input
                    type="range"
                    min={ZOOM_MIN}
                    max={ZOOM_MAX}
                    step={5}
                    value={zoom}
                    onChange={(event) => setZoom(Number(event.target.value))}
                  />
                </div>
                <div className="field">
                  <label>左栏宽度（{railWidth}px）</label>
                  <input
                    type="range"
                    min={RAIL_MIN}
                    max={RAIL_MAX}
                    step={10}
                    value={railWidth}
                    onChange={(event) => setRailWidth(Number(event.target.value))}
                  />
                </div>
                <div className="hint">这些偏好存在本机（localStorage），不随会话走。</div>
              </section>
            )}

            {section === 'about' && (
              <section className="settings-section">
                <h3>关于</h3>
                <dl className="kv">
                  <dt>paboot Desktop</dt>
                  <dd>{info?.appVersion ?? '—'}</dd>
                  <dt>daemon</dt>
                  <dd>
                    v{found?.version ?? '—'}
                    <span className="hint">（来自 /api/health）</span>
                  </dd>
                  <dt>Electron</dt>
                  <dd>{info?.electron ?? '—'}</dd>
                  <dt>Chromium</dt>
                  <dd>{info?.chrome ?? '—'}</dd>
                  <dt>Node</dt>
                  <dd>{info?.node ?? '—'}</dd>
                </dl>
                <div className="hint">
                  桌面端不做客户端更新，升级请手动下载安装包重装。
                  <br />
                  退出应用时的 daemon 去留确认要等 M4——只有本应用 spawn 的 daemon 才需要问，
                  而当前只做附着，附着的 daemon 不问也不停。
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
