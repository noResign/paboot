import AVFoundation
import Combine
import PabootMarkdownUI
import PabootProtocol
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// One conversation: transcript, composer, approvals, session settings.
final class ChatViewController: UIViewController {
    let viewModel: ChatViewModel
    var sessionIdentifier: String? { viewModel.state.sessionId }
    private var cancellables = Set<AnyCancellable>()
    private let attachmentImageCache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 64
        cache.totalCostLimit = 50 * 1024 * 1024
        return cache
    }()

    private let tableView = UITableView(frame: .zero, style: .plain)
    private let bottomBar = ChatBottomBar()
    private let mentionOverlay = ChatMentionOverlayView()
    var inputBar: ChatInputBar { bottomBar.inputBar }
    let quickPromptBar = QuickPromptBarView()
    private let reconnectBanner = UILabel()
    private let providerHintBanner = UIButton(type: .system)
    private let loadingOverlay = UIView()
    private let loadingSpinner = UIActivityIndicatorView(style: .medium)
    private let historyHeaderView = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 40))
    private let historyHeaderSpinner = UIActivityIndicatorView(style: .medium)
    private let historyHeaderButton = UIButton(type: .system)
    private let jumpButton = UIButton(type: .system)
    private let titleLabel = UILabel()
    private let subtitleLabel = UILabel()
    var bottomStack: UIStackView!
    let voiceRecorder = VoiceRecorder()
    let voiceOverlay = VoiceInputOverlay()
    var isRecordingVoice = false
    var voiceTask: Task<Void, Never>?
    weak var voiceToastView: UIView?

    private var dataSource: UITableViewDiffableDataSource<String, String>!
    private let markdownStyle = AppMarkdownStyle.transcript()
    private var rowsByID: [String: ChatTranscriptRow] = [:]
    private var lastRowIDs: [String] = []
    private var lastRowFingerprints: [String: Int] = [:]
    private var expandedTraceKeys: [String: Bool] = [:]
    private var cachedRowHeights: [String: CGFloat] = [:]
    private var cachedRowHeightWidth: CGFloat = 0
    private var hasRenderedOnce = false
    private var lastHistoryPrependNonce = 0
    private var isFollowingBottom = true
    private var isUpdatingBottomInset = false
    private var isScrollingToBottom = false
    private var lastTableViewSize: CGSize = .zero
    var presentedPermissionID: String?
    var permissionAlert: UIViewController?
    var dismissingPermission = false
    var menuSignature: String?
    var lastPresentedError: String?
    private var presentedError = false
    var lastQuickPromptScopeKey: String?
    var quickPromptBarVisible = false

    init(viewModel: ChatViewModel) {
        self.viewModel = viewModel
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()

        view.backgroundColor = Theme.Colors.background
        navigationItem.largeTitleDisplayMode = .never

        configureNavigationTitle()
        configureTable()
        configureBottomStack()
        configureKeyboardDismissal()
        configureLoadingOverlay()
        configureJumpButton()
        configureDataSource()
        bind()

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: nil
        )

        viewModel.start()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // Render after the pop/push animation. Doing it in viewWillAppear blocked
        // the navigation transition while the transcript relaid itself out.
        renderAll()
        if let id = sessionIdentifier { RunNotifications.shared.clearSession(id) }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if abs(tableView.bounds.width - cachedRowHeightWidth) > 0.5 {
            cachedRowHeightWidth = tableView.bounds.width
            cachedRowHeights.removeAll(keepingCapacity: true)
        }
        guard bottomStack != nil, !isUpdatingBottomInset else { return }
        let overlap = max(0, tableView.frame.maxY - bottomStack.frame.minY)
        let inset = overlap + Spacing.md
        let viewportChanged = tableView.bounds.size != lastTableViewSize
        lastTableViewSize = tableView.bounds.size
        guard abs(tableView.contentInset.bottom - inset) > 0.5 else {
            // Pin only when the viewport actually resized (keyboard, rotation,
            // split view). Cell growth and unrelated layout passes must not move
            // the list, and a layout change must never fight an active pan.
            if viewportChanged, canAutoScroll {
                scrollToBottom()
            }
            return
        }
        isUpdatingBottomInset = true
        let offset = tableView.contentOffset
        tableView.contentInset.bottom = inset
        tableView.verticalScrollIndicatorInsets.bottom = overlap
        if isFollowingBottom, !tableView.isDragging, !tableView.isDecelerating {
            scrollToBottom()
        } else {
            tableView.setContentOffset(offset, animated: false)
        }
        isUpdatingBottomInset = false
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Tear down only once the pop/dismiss actually completed; a cancelled interactive
        // swipe-back fires viewWillDisappear with isMovingFromParent == true.
        if isMovingFromParent || isBeingDismissed {
            if isRecordingVoice { endVoice(cancelled: true) }
            voiceTask?.cancel()
            voiceTask = nil
            viewModel.detach()
        }
    }

    override func didReceiveMemoryWarning() {
        super.didReceiveMemoryWarning()
        attachmentImageCache.removeAllObjects()
    }

    // MARK: - Layout

    private func configureNavigationTitle() {
        titleLabel.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.textAlignment = .center
        titleLabel.lineBreakMode = .byTruncatingTail

        subtitleLabel.font = Typography.caption
        subtitleLabel.textColor = Theme.Colors.textSecondary
        subtitleLabel.textAlignment = .center
        subtitleLabel.lineBreakMode = .byTruncatingMiddle
        subtitleLabel.numberOfLines = 1
        subtitleLabel.isHidden = true

        let stack = UIStackView(arrangedSubviews: [titleLabel, subtitleLabel])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 0
        navigationItem.titleView = stack
    }

    private func configureTable() {
        tableView.translatesAutoresizingMaskIntoConstraints = false
        tableView.backgroundColor = Theme.Colors.background
        tableView.separatorStyle = .none
        tableView.keyboardDismissMode = .interactive
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 120
        tableView.contentInset = UIEdgeInsets(top: Spacing.sm, left: 0, bottom: Spacing.md, right: 0)
        tableView.register(
            UserMessageCell.self,
            forCellReuseIdentifier: UserMessageCell.reuseIdentifier
        )
        tableView.register(
            ContextResetDividerCell.self,
            forCellReuseIdentifier: ContextResetDividerCell.reuseIdentifier
        )
        tableView.register(
            AssistantHeaderCell.self,
            forCellReuseIdentifier: AssistantHeaderCell.reuseIdentifier
        )
        tableView.register(
            MarkdownTextCell.self,
            forCellReuseIdentifier: MarkdownTextCell.reuseIdentifier
        )
        tableView.register(
            MarkdownCodeCell.self,
            forCellReuseIdentifier: MarkdownCodeCell.reuseIdentifier
        )
        tableView.register(
            MarkdownTableCell.self,
            forCellReuseIdentifier: MarkdownTableCell.reuseIdentifier
        )
        tableView.register(
            MarkdownRuleCell.self,
            forCellReuseIdentifier: MarkdownRuleCell.reuseIdentifier
        )
        tableView.register(
            AssistantThinkingCell.self,
            forCellReuseIdentifier: AssistantThinkingCell.reuseIdentifier
        )
        tableView.register(
            AssistantToolsCell.self,
            forCellReuseIdentifier: AssistantToolsCell.reuseIdentifier
        )
        tableView.register(
            AssistantQuestionCell.self,
            forCellReuseIdentifier: AssistantQuestionCell.reuseIdentifier
        )
        tableView.register(
            AssistantNoticeCell.self,
            forCellReuseIdentifier: AssistantNoticeCell.reuseIdentifier
        )
        tableView.register(
            AssistantFooterCell.self,
            forCellReuseIdentifier: AssistantFooterCell.reuseIdentifier
        )
        tableView.delegate = self
        configureHistoryHeader()

        view.addSubview(tableView)
        NSLayoutConstraint.activate([
            tableView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
    }

    private func configureHistoryHeader() {
        historyHeaderView.backgroundColor = .clear

        historyHeaderSpinner.hidesWhenStopped = true
        historyHeaderButton.titleLabel?.font = Typography.caption
        historyHeaderButton.addTarget(self, action: #selector(loadMoreHistoryTapped), for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [historyHeaderSpinner, historyHeaderButton])
        stack.axis = .horizontal
        stack.alignment = .center
        stack.spacing = Spacing.xs
        stack.translatesAutoresizingMaskIntoConstraints = false
        historyHeaderView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: historyHeaderView.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: historyHeaderView.centerYAnchor),
        ])
    }

    @objc private func loadMoreHistoryTapped() {
        viewModel.loadMoreHistory()
    }

    private func updateHistoryHeader(_ state: ChatViewModel.State) {
        let shouldShow = state.hasMoreHistory || state.loadingMoreHistory || state.loadMoreError != nil
        if shouldShow {
            if state.loadingMoreHistory {
                historyHeaderSpinner.startAnimating()
                historyHeaderButton.setTitle("正在加载更早消息…", for: .normal)
                historyHeaderButton.setTitleColor(Theme.Colors.textSecondary, for: .normal)
                historyHeaderButton.isEnabled = false
            } else if let error = state.loadMoreError {
                historyHeaderSpinner.stopAnimating()
                historyHeaderButton.setTitle("\(error)，点击重试", for: .normal)
                historyHeaderButton.setTitleColor(Theme.Colors.error, for: .normal)
                historyHeaderButton.isEnabled = true
            } else {
                historyHeaderSpinner.stopAnimating()
                historyHeaderButton.setTitle("加载更早消息", for: .normal)
                historyHeaderButton.setTitleColor(Theme.Colors.textSecondary, for: .normal)
                historyHeaderButton.isEnabled = true
            }
            if tableView.tableHeaderView !== historyHeaderView {
                historyHeaderView.frame = CGRect(x: 0, y: 0, width: max(tableView.bounds.width, 1), height: 40)
                tableView.tableHeaderView = historyHeaderView
            }
        } else if tableView.tableHeaderView != nil {
            historyHeaderSpinner.stopAnimating()
            tableView.tableHeaderView = nil
        }
    }

    private func configureBottomStack() {
        reconnectBanner.text = "连接中断，正在重连…"
        reconnectBanner.font = Typography.caption
        reconnectBanner.textColor = Theme.Colors.warning
        reconnectBanner.textAlignment = .center
        reconnectBanner.backgroundColor = Theme.Colors.warning.withAlphaComponent(0.12)
        reconnectBanner.isHidden = true
        reconnectBanner.heightAnchor.constraint(greaterThanOrEqualToConstant: 28).isActive = true

        providerHintBanner.setTitle("空间管家基于 Builtin 运行，点此前往「设置 → 模型」配置模型 Provider", for: .normal)
        providerHintBanner.titleLabel?.font = Typography.caption
        providerHintBanner.titleLabel?.numberOfLines = 0
        providerHintBanner.titleLabel?.textAlignment = .center
        providerHintBanner.setTitleColor(Theme.Colors.warning, for: .normal)
        providerHintBanner.backgroundColor = Theme.Colors.warning.withAlphaComponent(0.12)
        providerHintBanner.contentEdgeInsets = UIEdgeInsets(top: 6, left: 12, bottom: 6, right: 12)
        providerHintBanner.isHidden = true
        providerHintBanner.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.view.endEditing(true)
            (self.navigationController?.parent as? MainTabBarController)?.navigateFromChat(to: .settings)
        }, for: .touchUpInside)

        quickPromptBar.isHidden = true
        quickPromptBar.onPick = { [weak self] prompt in
            self?.inputBar.setText(prompt.content)
        }
        quickPromptBar.onManage = { [weak self] in
            self?.presentQuickPrompts()
        }

        inputBar.onSend = { [weak self] text in
            guard let self else { return }
            self.isFollowingBottom = true
            self.jumpButton.isHidden = true
            self.viewModel.send(text)
        }
        inputBar.onStop = { [weak self] in
            self?.viewModel.stop()
        }
        inputBar.onAddImage = { [weak self] in
            self?.presentImagePicker()
        }
        inputBar.onRemoveAttachment = { [weak self] id in
            self?.viewModel.removeAttachment(id: id)
        }
        inputBar.onMicPress = { [weak self] in self?.beginVoice() }
        inputBar.onMicRelease = { [weak self] in self?.endVoice(cancelled: false) }
        inputBar.onMicCancel = { [weak self] in self?.endVoice(cancelled: true) }
        inputBar.onMicCancelArmed = { [weak self] armed in
            self?.voiceOverlay.setCancelArmed(armed)
        }
        inputBar.onMentionCandidatesChanged = { [weak self] candidates, onPick in
            self?.mentionOverlay.update(candidates: candidates, onPick: onPick)
        }
        voiceRecorder.onLevel = { [weak self] level in
            self?.voiceOverlay.updateLevel(level)
        }
        voiceRecorder.onMaxDuration = { [weak self] in
            self?.endVoice(cancelled: false)
        }

        bottomBar.onNavigate = { [weak self] destination in
            guard let self else { return }
            self.view.endEditing(true)
            (self.navigationController?.parent as? MainTabBarController)?.navigateFromChat(to: destination)
        }

        bottomStack = UIStackView(arrangedSubviews: [reconnectBanner, providerHintBanner, quickPromptBar, bottomBar])
        bottomStack.axis = .vertical
        bottomStack.spacing = 0
        bottomStack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(bottomStack)

        view.addSubview(mentionOverlay)
        NSLayoutConstraint.activate([
            mentionOverlay.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.lg),
            mentionOverlay.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.lg),
            mentionOverlay.bottomAnchor.constraint(equalTo: bottomBar.topAnchor, constant: -8),
        ])

        // Owned by the bottom bar so the keyboard-dismiss recognizer already
        // ignores taps inside the composer.
        bottomBar.addSubview(voiceOverlay)
        NSLayoutConstraint.activate([
            voiceOverlay.leadingAnchor.constraint(equalTo: bottomBar.leadingAnchor, constant: Spacing.lg),
            voiceOverlay.trailingAnchor.constraint(equalTo: bottomBar.trailingAnchor, constant: -Spacing.lg),
            voiceOverlay.topAnchor.constraint(equalTo: bottomBar.topAnchor),
            voiceOverlay.bottomAnchor.constraint(equalTo: bottomBar.bottomAnchor),
        ])

        // With the keyboard dismissed, rest 8 pt below the safe area. With it
        // visible, the required upper bound keeps the composer above the keyboard.
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        let keyboardBottom = bottomStack.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor)
        keyboardBottom.priority = .defaultHigh
        NSLayoutConstraint.activate([
            bottomStack.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bottomStack.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            keyboardBottom,
            bottomStack.bottomAnchor.constraint(lessThanOrEqualTo: view.keyboardLayoutGuide.topAnchor),
            bottomStack.bottomAnchor.constraint(
                lessThanOrEqualTo: view.safeAreaLayoutGuide.bottomAnchor,
                constant: ChatBottomBar.bottomOffset
            ),
            tableView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
    }

    private func configureKeyboardDismissal() {
        let tap = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
        tap.cancelsTouchesInView = false
        tap.delaysTouchesEnded = false
        tap.delegate = self
        view.addGestureRecognizer(tap)
    }

    @objc private func dismissKeyboard() {
        view.endEditing(true)
    }

    private func configureLoadingOverlay() {
        loadingOverlay.translatesAutoresizingMaskIntoConstraints = false
        loadingOverlay.backgroundColor = Theme.Colors.background
        loadingOverlay.isHidden = true

        let label = UILabel()
        label.text = "正在加载对话…"
        label.font = Typography.body
        label.textColor = Theme.Colors.textSecondary

        let stack = UIStackView(arrangedSubviews: [loadingSpinner, label])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = Spacing.sm
        stack.translatesAutoresizingMaskIntoConstraints = false
        loadingOverlay.addSubview(stack)

        view.addSubview(loadingOverlay)
        NSLayoutConstraint.activate([
            loadingOverlay.topAnchor.constraint(equalTo: tableView.topAnchor),
            loadingOverlay.bottomAnchor.constraint(equalTo: bottomStack.topAnchor),
            loadingOverlay.leadingAnchor.constraint(equalTo: tableView.leadingAnchor),
            loadingOverlay.trailingAnchor.constraint(equalTo: tableView.trailingAnchor),
            stack.centerXAnchor.constraint(equalTo: loadingOverlay.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: loadingOverlay.centerYAnchor),
        ])
    }

    private func configureJumpButton() {
        var configuration = UIButton.Configuration.filled()
        configuration.image = UIImage(systemName: "arrow.down.to.line")
        configuration.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 15, weight: .medium)
        configuration.baseBackgroundColor = Theme.Colors.surface2.withAlphaComponent(0.85)
        configuration.baseForegroundColor = Theme.Colors.textSecondary
        configuration.cornerStyle = .capsule
        // A smaller visual button while retaining the full 44 pt touch target.
        configuration.background.backgroundInsets = NSDirectionalEdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4)

        jumpButton.configuration = configuration
        jumpButton.translatesAutoresizingMaskIntoConstraints = false
        jumpButton.isHidden = true
        jumpButton.accessibilityLabel = "回到底部"
        jumpButton.accessibilityIdentifier = "chat.jumpToBottom"
        jumpButton.addAction(
            UIAction { [weak self] _ in
                guard let self else { return }
                self.isFollowingBottom = true
                self.jumpButton.isHidden = true
                // Resolve estimated row heights at the destination before aligning
                // the content end. A long animated offset can use stale estimates.
                self.scrollToBottom()
            },
            for: .touchUpInside
        )
        view.addSubview(jumpButton)

        NSLayoutConstraint.activate([
            jumpButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.md),
            jumpButton.bottomAnchor.constraint(equalTo: bottomStack.topAnchor, constant: -Spacing.sm),
            jumpButton.widthAnchor.constraint(equalToConstant: 44),
            jumpButton.heightAnchor.constraint(equalToConstant: 44),
        ])
    }

    private func configureDataSource() {
        dataSource = UITableViewDiffableDataSource<String, String>(
            tableView: tableView
        ) { [weak self] tableView, indexPath, id in
            guard let self, let row = self.rowsByID[id] else {
                return UITableViewCell()
            }

            let contentWidth = max(tableView.bounds.width - Spacing.md * 2, 1)

            switch row.kind {
            case .user(let message):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: UserMessageCell.reuseIdentifier,
                    for: indexPath
                ) as! UserMessageCell
                cell.configure(
                    text: message.text,
                    sentAt: message.sentAt,
                    attachmentIds: message.attachmentIds
                ) { [weak self] id, completion in
                    guard let self else {
                        completion(nil)
                        return
                    }
                    let cacheKey = id as NSString
                    if let cached = self.attachmentImageCache.object(forKey: cacheKey) {
                        completion(cached)
                        return
                    }
                    Task { [weak self] in
                        guard let self, let data = await self.viewModel.attachmentData(id: id) else {
                            completion(nil)
                            return
                        }
                        let decoded = await Task.detached(priority: .userInitiated) { () -> (UIImage, Int)? in
                            guard let image = UIImage(data: data) else { return nil }
                            let prepared = image.preparingForDisplay() ?? image
                            let cost: Int
                            if let cgImage = prepared.cgImage {
                                cost = cgImage.bytesPerRow * cgImage.height
                            } else {
                                cost = Int(
                                    prepared.size.width * prepared.size.height * prepared.scale * prepared.scale * 4
                                )
                            }
                            return (prepared, max(cost, 1))
                        }.value
                        guard let (image, cost) = decoded else {
                            completion(nil)
                            return
                        }
                        self.attachmentImageCache.setObject(image, forKey: cacheKey, cost: cost)
                        completion(image)
                    }
                }
                return cell

            case .divider(let text):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: ContextResetDividerCell.reuseIdentifier,
                    for: indexPath
                ) as! ContextResetDividerCell
                cell.configure(text: text)
                return cell

            case .assistantHeader(
                let traceKey,
                let agentId,
                let agentName,
                let traceBlocks,
                let allBlocks,
                let todos,
                let live
            ):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: AssistantHeaderCell.reuseIdentifier,
                    for: indexPath
                ) as! AssistantHeaderCell
                cell.configure(
                    traceKey: traceKey,
                    agentId: agentId,
                    agentName: agentName,
                    traceBlocks: traceBlocks,
                    allBlocks: allBlocks,
                    todos: todos,
                    live: live,
                    expandedOverride: self.expandedTraceKeys[traceKey],
                    topPadding: row.topPadding,
                    bottomPadding: row.bottomPadding
                ) { [weak self] expanded in
                    self?.expandedTraceKeys[traceKey] = expanded
                    self?.cachedRowHeights.removeValue(forKey: row.id)
                }
                return cell

            case .markdownText(let attributed):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: MarkdownTextCell.reuseIdentifier,
                    for: indexPath
                ) as! MarkdownTextCell
                cell.configure(
                    attributedText: attributed,
                    topPadding: row.topPadding,
                    bottomPadding: row.bottomPadding
                )
                return cell

            case .markdownCode(_, _, let highlighted):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: MarkdownCodeCell.reuseIdentifier,
                    for: indexPath
                ) as! MarkdownCodeCell
                cell.configure(
                    highlighted: highlighted,
                    availableWidth: contentWidth,
                    topPadding: row.topPadding,
                    bottomPadding: row.bottomPadding
                )
                return cell

            case .markdownTable(let headers, let rows, let columnWidths, let height):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: MarkdownTableCell.reuseIdentifier,
                    for: indexPath
                ) as! MarkdownTableCell
                cell.configure(
                    headers: headers,
                    rows: rows,
                    columnWidths: columnWidths,
                    height: height,
                    topPadding: row.topPadding,
                    bottomPadding: row.bottomPadding
                )
                return cell

            case .markdownRule:
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: MarkdownRuleCell.reuseIdentifier,
                    for: indexPath
                ) as! MarkdownRuleCell
                cell.configure(topPadding: row.topPadding, bottomPadding: row.bottomPadding)
                return cell

            case .assistantThinking(let block):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: AssistantThinkingCell.reuseIdentifier,
                    for: indexPath
                ) as! AssistantThinkingCell
                cell.configure(
                    block: block,
                    topPadding: row.topPadding,
                    bottomPadding: row.bottomPadding
                )
                return cell

            case .assistantTools(let tools):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: AssistantToolsCell.reuseIdentifier,
                    for: indexPath
                ) as! AssistantToolsCell
                cell.configure(
                    tools: tools,
                    streaming: self.viewModel.state.streaming,
                    topPadding: row.topPadding,
                    bottomPadding: row.bottomPadding
                )
                return cell

            case .assistantQuestion(let block, let streaming):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: AssistantQuestionCell.reuseIdentifier,
                    for: indexPath
                ) as! AssistantQuestionCell
                cell.configure(
                    block: block,
                    streaming: streaming,
                    topPadding: row.topPadding,
                    bottomPadding: row.bottomPadding
                ) { [weak self] toolUseId, text, answers in
                    guard let self else { return }
                    self.isFollowingBottom = true
                    self.jumpButton.isHidden = true
                    self.viewModel.answerQuestion(
                        toolUseId: toolUseId,
                        answerText: text,
                        answers: answers
                    )
                }
                return cell

            case .assistantNotice(let text):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: AssistantNoticeCell.reuseIdentifier,
                    for: indexPath
                ) as! AssistantNoticeCell
                cell.configure(text: text, topPadding: row.topPadding, bottomPadding: row.bottomPadding)
                return cell

            case .assistantFooter(let error, let canForward, let speaker, let forwardText):
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: AssistantFooterCell.reuseIdentifier,
                    for: indexPath
                ) as! AssistantFooterCell
                let action: (() -> Void)? = canForward ? { [weak self] in
                    self?.presentForwardSheet(speakerName: speaker, conclusion: forwardText)
                } : nil
                cell.configure(
                    error: error,
                    canForward: canForward,
                    topPadding: row.topPadding,
                    bottomPadding: row.bottomPadding,
                    onForward: action
                )
                return cell
            }
        }
        dataSource.defaultRowAnimation = .none
    }

    private func bind() {
        // Transcript stream: throttled so rapid streaming deltas don't flood table layouts
        // and never trigger unrelated UI rebuilds (menu, quick prompts, media, permissions).
        viewModel.$state
            .throttle(for: .milliseconds(60), scheduler: RunLoop.main, latest: true)
            .sink { [weak self] state in
                self?.render(state)
            }
            .store(in: &cancellables)

        viewModel.$state
            .map { MenuLifecycleKey(sessionId: $0.sessionId, streaming: $0.streaming) }
            .removeDuplicates()
            .sink { [weak self] _ in
                self?.updateMenu()
                self?.updateQuickPromptBar()
            }
            .store(in: &cancellables)

        viewModel.media.$state
            .sink { [weak self] mediaState in
                self?.renderMedia(mediaState)
            }
            .store(in: &cancellables)

        viewModel.permissions.$state
            .sink { [weak self] permissionState in
                self?.updatePermissionAlert(permissionState)
            }
            .store(in: &cancellables)

        viewModel.config.$state
            .sink { [weak self] _ in
                guard let self else { return }
                self.updateSubtitle(self.viewModel.state)
                self.updateMenu()
            }
            .store(in: &cancellables)

        viewModel.roomAgents.$state
            .sink { [weak self] agentState in
                self?.renderRoomAgents(agentState)
            }
            .store(in: &cancellables)

        viewModel.quickPrompts.$state
            .sink { [weak self] _ in
                self?.updateQuickPromptBar()
                self?.updateMenu()
            }
            .store(in: &cancellables)
    }

    private struct MenuLifecycleKey: Equatable {
        let sessionId: String?
        let streaming: Bool
    }

    // MARK: - Rendering

    func renderAll() {
        render(viewModel.state)
        renderMedia(viewModel.media.state)
        renderRoomAgents(viewModel.roomAgents.state)
        updatePermissionAlert(viewModel.permissions.state)
        updateQuickPromptBar()
        updateMenu()
    }

    private func renderMedia(_ mediaState: ChatMediaController.State) {
        inputBar.setAttachments(mediaState.attachments)
        inputBar.setMicEnabled(!mediaState.transcribing)
    }

    private func renderRoomAgents(_ agentState: RoomAgentsController.State) {
        let mentionCandidates: [MentionCandidate]
        if agentState.directAgentId != nil {
            mentionCandidates = []
        } else {
            let memberIds = Set(agentState.sessionAgents.map(\.id))
            mentionCandidates = agentState.sessionAgents.map { MentionCandidate(id: $0.id, name: $0.name) }
                + agentState.workspaceAgents
                    .filter { $0.enabled && !memberIds.contains($0.id) }
                    .map { MentionCandidate(id: $0.id, name: $0.name) }
        }
        inputBar.setMentionAgents(mentionCandidates)

        let directWorkspaceAgent = agentState.directAgentId.flatMap { id in
            agentState.workspaceAgents.first(where: { $0.id == id })
        }
        let isSpaceManagerOffline =
            directWorkspaceAgent?.isSpaceManager == true
            && directWorkspaceAgent?.enabled == true
            && directWorkspaceAgent?.online == false
        providerHintBanner.isHidden = !isSpaceManagerOffline

        updateQuickPromptBar()
        updateMenu()
    }

    private func render(_ state: ChatViewModel.State) {
        titleLabel.text = state.title
        updateSubtitle(state)
        inputBar.setStreaming(state.streaming)
        inputBar.isUserInteractionEnabled = !state.loadingHistory
        inputBar.alpha = state.loadingHistory ? 0.6 : 1
        reconnectBanner.isHidden = !state.reconnecting
        updateLoading(state)

        if let error = state.error {
            if view.window != nil {
                let needsReconnect = state.requiresReconnect
                viewModel.consumeError()
                presentError(error, needsReconnect: needsReconnect)
            }
        } else {
            lastPresentedError = nil
        }

        let didPrepend = state.historyPrependNonce != lastHistoryPrependNonce
        var prependAnchorID: String?
        var prependAnchorOffset: CGFloat = 0
        if didPrepend {
            lastHistoryPrependNonce = state.historyPrependNonce
            if let topIndexPath = tableView.indexPathsForVisibleRows?.first,
               let id = dataSource.itemIdentifier(for: topIndexPath) {
                prependAnchorID = id
                prependAnchorOffset = tableView.rectForRow(at: topIndexPath).minY - tableView.contentOffset.y
            }
            isFollowingBottom = false
        }

        updateHistoryHeader(state)

        let rows = ChatTranscriptRowBuilder.build(
            messages: state.messages,
            streaming: state.streaming,
            hasSession: state.sessionId != nil,
            directAgentName: viewModel.roomAgents.state.directAgentName,
            style: markdownStyle
        )

        rowsByID = Dictionary(
            rows.map { ($0.id, $0) },
            uniquingKeysWith: { first, _ in first }
        )

        let ids = rows.map(\.id)
        let newFingerprints = Dictionary(
            rows.map { ($0.id, $0.fingerprint) },
            uniquingKeysWith: { first, _ in first }
        )

        var changedExistingIDs: [String] = []
        let previousIDSet = Set(lastRowIDs)
        for row in rows where previousIDSet.contains(row.id) {
            if lastRowFingerprints[row.id] != row.fingerprint {
                changedExistingIDs.append(row.id)
                cachedRowHeights.removeValue(forKey: row.id)
            }
        }

        if ids != lastRowIDs {
            lastRowIDs = ids
            lastRowFingerprints = newFingerprints
            var snapshot = NSDiffableDataSourceSnapshot<String, String>()
            snapshot.appendSections(["messages"])
            snapshot.appendItems(ids, toSection: "messages")
            if !changedExistingIDs.isEmpty {
                snapshot.reconfigureItems(changedExistingIDs)
            }
            if didPrepend {
                isScrollingToBottom = true
                UIView.performWithoutAnimation {
                    dataSource.apply(snapshot, animatingDifferences: false)
                    tableView.layoutIfNeeded()
                    if let anchorID = prependAnchorID,
                       let newIndexPath = dataSource.indexPath(for: anchorID) {
                        tableView.scrollToRow(at: newIndexPath, at: .top, animated: false)
                        tableView.layoutIfNeeded()
                        let targetY = tableView.rectForRow(at: newIndexPath).minY - prependAnchorOffset
                        let minOffset = -tableView.adjustedContentInset.top
                        tableView.setContentOffset(
                            CGPoint(x: tableView.contentOffset.x, y: max(minOffset, targetY)),
                            animated: false
                        )
                    }
                }
                isScrollingToBottom = false
            } else {
                dataSource.apply(snapshot, animatingDifferences: false) { [weak self] in
                    guard let self, self.canAutoScroll else { return }
                    self.scrollToBottom()
                    self.alignToBottomAfterLayoutSettles()
                }
            }
            hasRenderedOnce = true
        } else if !changedExistingIDs.isEmpty {
            lastRowFingerprints = newFingerprints
            var snapshot = dataSource.snapshot()
            snapshot.reconfigureItems(changedExistingIDs)
            dataSource.apply(snapshot, animatingDifferences: false) { [weak self] in
                guard let self, self.canAutoScroll else { return }
                self.scrollToBottom()
                self.alignToBottomAfterLayoutSettles()
            }
        }

        jumpButton.isHidden = isFollowingBottom || ids.isEmpty
    }

    private func updateSubtitle(_ state: ChatViewModel.State) {
        var parts: [String] = []
        let runtime = viewModel.config.state.runtime
        if !runtime.isEmpty { parts.append(runtime) }
        if let usage = state.contextUsage { parts.append(usage.display) }

        subtitleLabel.text = parts.joined(separator: " · ")
        subtitleLabel.isHidden = parts.isEmpty
    }

    private func updateLoading(_ state: ChatViewModel.State) {
        let loading = state.loadingHistory && state.messages.isEmpty
        loadingOverlay.isHidden = !loading
        if loading {
            loadingSpinner.startAnimating()
        } else {
            loadingSpinner.stopAnimating()
        }
    }

    private var canAutoScroll: Bool {
        isFollowingBottom && !isScrollingToBottom
            && !tableView.isDragging && !tableView.isDecelerating
    }

    private func contentEnd() -> CGFloat {
        max(
            -tableView.adjustedContentInset.top,
            tableView.contentSize.height + tableView.adjustedContentInset.bottom - tableView.bounds.height
        )
    }

    private func scrollToBottom() {
        guard !lastRowIDs.isEmpty, !isScrollingToBottom else { return }
        isScrollingToBottom = true
        defer { isScrollingToBottom = false }

        tableView.layoutIfNeeded()
        guard abs(tableView.contentOffset.y - contentEnd()) > 0.5 else { return }
        // Resolve estimated row heights at the destination before aligning the end.
        if let last = dataSource.indexPath(for: lastRowIDs.last!) {
            tableView.scrollToRow(at: last, at: .bottom, animated: false)
            tableView.layoutIfNeeded()
        }
        let bottom = contentEnd()
        guard abs(tableView.contentOffset.y - bottom) > 0.5 else { return }
        tableView.setContentOffset(CGPoint(x: tableView.contentOffset.x, y: bottom), animated: false)
    }

    /// Self-sizing rows can resolve after the snapshot's layout cycle, which moves
    /// the content end. Re-align once the next run loop has applied those heights
    /// so entering a long conversation (or a batch of new messages) lands at the
    /// bottom instead of a screen short.
    private func alignToBottomAfterLayoutSettles() {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.canAutoScroll else { return }
            self.tableView.layoutIfNeeded()
            guard abs(self.tableView.contentOffset.y - self.contentEnd()) > 0.5 else { return }
            self.scrollToBottom()
        }
    }
}

extension ChatViewController: UITableViewDelegate {
    func tableView(_ tableView: UITableView, estimatedHeightForRowAt indexPath: IndexPath) -> CGFloat {
        guard let id = dataSource.itemIdentifier(for: indexPath) else { return 64 }
        if let cached = cachedRowHeights[id] {
            return cached
        }
        guard let row = rowsByID[id] else { return 64 }
        let contentWidth = max(tableView.bounds.width - Spacing.md * 2, 1)
        let padding = row.topPadding + row.bottomPadding
        let estimated: CGFloat

        switch row.kind {
        case .divider:
            estimated = 36

        case .user(let message):
            let maxBubbleTextWidth = max(tableView.bounds.width - 56 - Spacing.md - 26, 80)
            let rect = (message.text as NSString).boundingRect(
                with: CGSize(width: maxBubbleTextWidth, height: .greatestFiniteMagnitude),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                attributes: [.font: Typography.body],
                context: nil
            )
            let attachmentsHeight: CGFloat = message.attachmentIds.isEmpty ? 0 : 72
            estimated = ceil(rect.height) + 46 + attachmentsHeight

        case .assistantHeader(let traceKey, _, let agentName, _, _, let todos, let live):
            var height = padding + 22
            if agentName != nil { height += 20 }
            let open = expandedTraceKeys[traceKey] ?? false
            if open { height += 160 }
            else if live && !todos.isEmpty { height += min(220, CGFloat(todos.count) * 26 + 24) }
            estimated = height

        case .markdownText(let attributed):
            let rect = attributed.boundingRect(
                with: CGSize(width: contentWidth, height: .greatestFiniteMagnitude),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                context: nil
            )
            estimated = ceil(rect.height) + padding

        case .markdownCode(_, _, let highlighted):
            estimated = MarkdownCodeBlockView.measureHeight(for: highlighted, containerWidth: contentWidth) + padding

        case .markdownTable(_, _, _, let height):
            estimated = max(height, 36) + padding

        case .markdownRule:
            estimated = 1 + max(row.topPadding, 6) + max(row.bottomPadding, 6)

        case .assistantThinking:
            estimated = 42 + padding

        case .assistantTools:
            estimated = 48 + padding

        case .assistantQuestion:
            estimated = 160 + padding

        case .assistantNotice:
            estimated = 28 + padding

        case .assistantFooter(let error, let canForward, _, _):
            var height = padding
            if let error, !error.isEmpty { height += 24 }
            if canForward { height += 28 }
            estimated = max(height, 28)
        }

        if tableView.bounds.width > 0 {
            cachedRowHeights[id] = estimated
        }
        return estimated
    }

    func tableView(_ tableView: UITableView, willDisplay cell: UITableViewCell, forRowAt indexPath: IndexPath) {
        guard let id = dataSource.itemIdentifier(for: indexPath) else { return }
        let height = cell.bounds.height
        if height > 0 {
            cachedRowHeights[id] = height
        }
    }

    func tableView(_ tableView: UITableView, didEndDisplaying cell: UITableViewCell, forRowAt indexPath: IndexPath) {
        guard let id = dataSource.itemIdentifier(for: indexPath) else { return }
        let height = cell.bounds.height
        if height > 0 {
            cachedRowHeights[id] = height
        }
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        guard scrollView === tableView else { return true }
        // A status-bar tap scrolls without dragging or decelerating; treat it as
        // a user scroll so the next layout or render does not snap back.
        isFollowingBottom = false
        jumpButton.isHidden = lastRowIDs.isEmpty
        return true
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard scrollView === tableView, !isUpdatingBottomInset, !isScrollingToBottom,
              scrollView.isDragging || scrollView.isDecelerating else { return }
        // Self-sizing rows and snapshot updates also invoke this delegate. Only
        // an actual user scroll may turn off the request to follow the bottom.

        let distance = tableView.contentSize.height
            + tableView.adjustedContentInset.bottom
            - tableView.contentOffset.y
            - tableView.bounds.height
        isFollowingBottom = distance < 80
        jumpButton.isHidden = isFollowingBottom || lastRowIDs.isEmpty

        let topOffset = tableView.contentOffset.y + tableView.adjustedContentInset.top
        if topOffset <= 120,
           viewModel.state.hasMoreHistory,
           !viewModel.state.loadingMoreHistory,
           viewModel.state.loadMoreError == nil {
            viewModel.loadMoreHistory()
        }
    }
}

extension ChatViewController: UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        // Keep typing and composer actions focused; taps elsewhere dismiss the keyboard.
        var touchedView = touch.view
        while let current = touchedView {
            if current === bottomBar || current === mentionOverlay || current is UITextField {
                return false
            }
            if let textView = current as? UITextView, textView.isEditable {
                return false
            }
            touchedView = current.superview
        }
        return true
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        // Card expansion and text selection should still receive the same interaction.
        true
    }
}

extension ChatViewController: PHPickerViewControllerDelegate {
    private func presentImagePicker() {
        var configuration = PHPickerConfiguration()
        configuration.filter = .images
        configuration.selectionLimit = 8
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = self
        present(picker, animated: true)
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        for result in results.prefix(8) {
            let provider = result.itemProvider
            guard provider.canLoadObject(ofClass: UIImage.self) else { continue }
            provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { [weak self] data, _ in
                guard let self, let data, let prepared = Self.prepareImage(data) else { return }
                DispatchQueue.main.async {
                    self.viewModel.attachImage(
                        prepared.data,
                        contentType: prepared.mediaType,
                        previewData: prepared.preview
                    )
                }
            }
        }
    }

    private static func prepareImage(
        _ data: Data
    ) -> (data: Data, mediaType: String, preview: Data)? {
        guard let image = UIImage(data: data) else { return nil }
        let longest = max(image.size.width, image.size.height)
        if data.count <= 4 * 1024 * 1024, longest <= 2048 {
            return (data, sniffMime(data), data)
        }
        let scale = min(1, 2048 / max(longest, 1))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let renderer = UIGraphicsImageRenderer(size: size)
        let scaled = renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let output = scaled.jpegData(compressionQuality: 0.85) else { return nil }
        return (output, "image/jpeg", output)
    }

    private static func sniffMime(_ data: Data) -> String {
        if data.starts(with: [0x89, 0x50, 0x4e, 0x47]) { return "image/png" }
        if data.starts(with: [0xff, 0xd8, 0xff]) { return "image/jpeg" }
        if data.starts(with: Array("GIF8".utf8)) { return "image/gif" }
        if data.count > 12,
           data.starts(with: Array("RIFF".utf8)),
           data.subdata(in: 8..<12) == Data("WEBP".utf8) {
            return "image/webp"
        }
        return "image/jpeg"
    }
}
