import AVFoundation
import Combine
import PabootProtocol
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// One conversation: transcript, composer, approvals, session settings.
final class ChatViewController: UIViewController {
    private let viewModel: ChatViewModel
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
    private var inputBar: ChatInputBar { bottomBar.inputBar }
    private let quickPromptBar = QuickPromptBarView()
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
    private var bottomStack: UIStackView!
    private let voiceRecorder = VoiceRecorder()
    private let voiceOverlay = VoiceInputOverlay()
    private var isRecordingVoice = false
    private var voiceTask: Task<Void, Never>?
    private weak var voiceToastView: UIView?

    private var dataSource: UITableViewDiffableDataSource<String, String>!
    private var messagesByID: [String: ChatUiMessage] = [:]
    private var lastMessageIDs: [String] = []
    private var hasRenderedOnce = false
    private var lastHistoryPrependNonce = 0
    private var isFollowingBottom = true
    private var isUpdatingBottomInset = false
    private var isScrollingToBottom = false
    private var lastTableViewSize: CGSize = .zero
    private var presentedPermissionID: String?
    private var permissionAlert: UIViewController?
    private var dismissingPermission = false
    private var menuSignature: String?
    private var lastPresentedError: String?
    private var presentedError = false
    private var lastQuickPromptScopeKey: String?
    private var quickPromptBarVisible = false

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

    // MARK: - Voice input

    private func beginVoice() {
        guard !isRecordingVoice, !viewModel.media.state.transcribing else { return }
        guard AsrKeyStore.isConfigured else {
            presentAsrError(.notConfigured)
            return
        }
        switch AVAudioApplication.shared.recordPermission {
        case .granted:
            startVoiceRecording()
        case .denied:
            presentMicPermissionAlert()
        case .undetermined:
            Task { [weak self] in
                let granted = await VoiceRecorder.requestPermission()
                guard let self else { return }
                if granted {
                    self.showVoiceToast("已授权，请再次按住说话")
                } else {
                    self.presentMicPermissionAlert()
                }
            }
        @unknown default:
            presentMicPermissionAlert()
        }
    }

    private func startVoiceRecording() {
        view.endEditing(true)
        do {
            try voiceRecorder.start()
            isRecordingVoice = true
            inputBar.setRecording(true)
            voiceOverlay.showListening()
        } catch {
            showVoiceToast("无法启动录音")
        }
    }

    private func endVoice(cancelled: Bool) {
        guard isRecordingVoice else { return }
        isRecordingVoice = false
        inputBar.setRecording(false)
        if cancelled {
            voiceRecorder.cancel()
            voiceOverlay.hide()
            return
        }
        guard let data = voiceRecorder.stop() else {
            voiceOverlay.hide()
            showVoiceToast("没有识别到语音，请再说一次")
            return
        }
        voiceOverlay.showTranscribing()
        voiceTask?.cancel()
        voiceTask = Task { [weak self] in
            guard let self else { return }
            do {
                let text = try await self.viewModel.transcribeAudio(data)
                guard !Task.isCancelled else { return }
                self.voiceOverlay.hide()
                self.inputBar.appendText(text)
            } catch is CancellationError {
                self.voiceOverlay.hide()
            } catch let error as AsrServiceError {
                self.voiceOverlay.hide()
                self.presentAsrError(error)
            } catch {
                self.voiceOverlay.hide()
                self.showVoiceToast("语音识别失败，请稍后重试")
            }
        }
    }

    private func presentAsrError(_ error: AsrServiceError) {
        guard case .notConfigured = error else {
            showVoiceToast(error.errorDescription ?? "语音识别失败，请稍后重试")
            return
        }
        let alert = UIAlertController(
            title: "语音识别未配置",
            message: "请先在「模型 Provider」页填写 DeepSeek API Key。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "去设置", style: .default) { [weak self] _ in
            guard let self else { return }
            (self.navigationController?.parent as? MainTabBarController)?
                .navigateFromChat(to: .settings)
        })
        present(alert, animated: true)
    }

    private func presentMicPermissionAlert() {
        let alert = UIAlertController(
            title: "没有麦克风权限",
            message: "请在系统设置中允许 Paboot 使用麦克风。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "去设置", style: .default) { _ in
            if let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url)
            }
        })
        present(alert, animated: true)
    }

    @objc private func handleAppBackground() {
        if isRecordingVoice { endVoice(cancelled: true) }
    }

    @objc private func handleAudioInterruption(_ notification: Notification) {
        guard
            let info = notification.userInfo,
            let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: raw),
            type == .began
        else { return }
        if isRecordingVoice { endVoice(cancelled: true) }
    }

    private func showVoiceToast(_ text: String) {
        voiceToastView?.removeFromSuperview()
        let container = UIView()
        container.backgroundColor = Theme.Colors.surface2
        container.layer.cornerRadius = 14
        container.layer.cornerCurve = .continuous
        container.translatesAutoresizingMaskIntoConstraints = false

        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textPrimary
        label.numberOfLines = 0
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(label)
        view.addSubview(container)

        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: container.topAnchor, constant: Spacing.xs),
            label.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -Spacing.xs),
            label.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: Spacing.sm),
            label.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -Spacing.sm),
            container.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            container.bottomAnchor.constraint(equalTo: bottomStack.topAnchor, constant: -Spacing.xs),
            container.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: Spacing.lg),
            container.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -Spacing.lg),
        ])
        voiceToastView = container
        UIView.animate(withDuration: 0.2, delay: 2.2, options: [.curveEaseInOut]) {
            container.alpha = 0
        } completion: { _ in
            container.removeFromSuperview()
        }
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
            AssistantMessageCell.self,
            forCellReuseIdentifier: AssistantMessageCell.reuseIdentifier
        )
        tableView.register(
            ContextResetDividerCell.self,
            forCellReuseIdentifier: ContextResetDividerCell.reuseIdentifier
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
            guard let self, let message = self.messagesByID[id] else {
                return UITableViewCell()
            }

            switch message.role {
            case .user:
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

            case .assistant:
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: AssistantMessageCell.reuseIdentifier,
                    for: indexPath
                ) as! AssistantMessageCell
                let forwardText = message.blocks.compactMap { block -> String? in
                    guard case .text(let t) = block else { return nil }
                    let trimmed = t.trimmingCharacters(in: .whitespacesAndNewlines)
                    return trimmed.isEmpty ? nil : trimmed
                }.joined(separator: "\n\n")
                let forwardAction: (() -> Void)? = (self.viewModel.state.sessionId != nil && !forwardText.isEmpty) ? { [weak self] in
                    guard let self else { return }
                    let speaker = message.agentName ?? self.viewModel.roomAgents.state.directAgentName
                    self.presentForwardSheet(speakerName: speaker, conclusion: forwardText)
                } : nil
                cell.configure(
                    message: message,
                    streaming: self.viewModel.state.streaming,
                    onForward: forwardAction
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

            case .divider:
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: ContextResetDividerCell.reuseIdentifier,
                    for: indexPath
                ) as! ContextResetDividerCell
                cell.configure(text: message.text.isEmpty ? "上下文已清空" : message.text)
                return cell
            }
        }
        dataSource.defaultRowAnimation = .fade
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

    private func renderAll() {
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

        messagesByID = Dictionary(
            state.messages.map { ($0.id, $0) },
            uniquingKeysWith: { first, _ in first }
        )

        let ids = state.messages.map(\.id)
        if ids != lastMessageIDs {
            lastMessageIDs = ids
            var snapshot = NSDiffableDataSourceSnapshot<String, String>()
            snapshot.appendSections(["messages"])
            snapshot.appendItems(ids, toSection: "messages")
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
                dataSource.apply(snapshot, animatingDifferences: hasRenderedOnce) { [weak self] in
                    guard let self, self.canAutoScroll else { return }
                    self.scrollToBottom()
                    self.alignToBottomAfterLayoutSettles()
                }
            }
            hasRenderedOnce = true
        } else if let last = ids.last {
            var snapshot = dataSource.snapshot()
            snapshot.reconfigureItems([last])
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
        guard !lastMessageIDs.isEmpty, !isScrollingToBottom else { return }
        isScrollingToBottom = true
        defer { isScrollingToBottom = false }

        tableView.layoutIfNeeded()
        guard abs(tableView.contentOffset.y - contentEnd()) > 0.5 else { return }
        // Resolve estimated row heights at the destination before aligning the end.
        if let last = dataSource.indexPath(for: lastMessageIDs.last!) {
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

    // MARK: - Header menu

    private func updateMenu() {
        let state = viewModel.state
        let configState = viewModel.config.state
        let agentState = viewModel.roomAgents.state
        let quickPromptState = viewModel.quickPrompts.state

        let isDirectReadOnlyBot = agentState.directAgentId.map { id in
            agentState.sessionAgents.first(where: { $0.id == id })?.readOnly
                ?? agentState.workspaceAgents.first(where: { $0.id == id })?.readOnly
                ?? false
        } ?? false
        let signature = [
            configState.runtime,
            configState.permissionMode,
            configState.memoryMode,
            configState.bypassAllowed ? "1" : "0",
            isDirectReadOnlyBot ? "1" : "0",
            configState.model ?? "",
            state.sessionId ?? "",
            agentState.directAgentId ?? "",
            state.streaming ? "1" : "0",
            agentState.deletingSession ? "1" : "0",
            quickPromptState.supported ? "1" : "0",
            agentState.agentsSupported ? "1" : "0",
            "\(agentState.sessionAgents.count)",
            configState.models.map(\.id).joined(separator: ","),
            configState.modelParameters.map { "\($0.key)=\($0.value)" }.sorted().joined(separator: ","),
            ChatViewModel.quotaSummary(for: configState.quota) ?? "",
            ChatViewModel.quotaMenuSubtitle(for: configState.quota) ?? "",
        ].joined(separator: "|")

        guard signature != menuSignature else { return }
        menuSignature = signature

        let effectivePermissionMode = PermissionModeOptions.clamp(
            configState.permissionMode,
            bypassAllowed: configState.bypassAllowed
        )
        let permissionOptions = PermissionModeOptions.options(
            runtime: configState.runtime,
            bypassAllowed: configState.bypassAllowed
        )

        var permissionActions: [UIMenuElement] = []
        for option in permissionOptions {
            permissionActions.append(
                UIAction(
                    title: option.title,
                    subtitle: option.detail,
                    state: effectivePermissionMode == option.mode ? .on : .off
                ) { [weak self] _ in
                    self?.viewModel.setPermissionMode(option.mode)
                }
            )
        }

        let memoryOptions: [(mode: String, title: String)] = [
            ("normal", "记忆：正常"),
            ("no_injection", "记忆：只记录，不注入"),
            ("off", "记忆：本会话关闭"),
        ]
        var memoryActions: [UIMenuElement] = []
        for option in memoryOptions {
            let attributes: UIAction.Attributes = state.sessionId == nil ? .disabled : []
            memoryActions.append(
                UIAction(
                    title: option.title,
                    attributes: attributes,
                    state: configState.memoryMode == option.mode ? .on : .off
                ) { [weak self] _ in
                    self?.viewModel.setMemoryMode(option.mode)
                }
            )
        }
        let memoryMenu = UIMenu(title: "本会话记忆", children: memoryActions)

        let activeModelId = configState.model
            ?? configState.models.first(where: { $0.isDefault })?.id
            ?? configState.models.first?.id
        var modelChildren: [UIMenuElement] = []
        // 订阅额度：只有订阅套餐才有这一行；API key 登录时菜单里不占位。
        if let summary = ChatViewModel.quotaSummary(for: configState.quota) {
            modelChildren.append(
                UIAction(
                    title: summary,
                    subtitle: ChatViewModel.quotaMenuSubtitle(for: configState.quota),
                    attributes: .disabled
                ) { _ in }
            )
        }
        if configState.models.isEmpty {
            modelChildren.append(
                UIAction(title: "暂无可选模型", attributes: .disabled) { _ in }
            )
        } else {
            func makeModelElement(_ model: ModelOptionDto) -> UIMenuElement {
                let modelDisplayName = model.label.isEmpty ? model.id : model.label
                let isSelectedModel = activeModelId == model.id
                let nonEmptyParams = model.parameters.filter { !$0.values.isEmpty }
                if nonEmptyParams.isEmpty {
                    return UIAction(
                        title: modelDisplayName,
                        state: isSelectedModel ? .on : .off
                    ) { [weak self] _ in
                        self?.viewModel.setModel(model.id)
                    }
                }
                let primary = nonEmptyParams[0]
                let activeValueId = isSelectedModel
                    ? (configState.modelParameters[primary.id] ?? primary.defaultId)
                    : primary.defaultId
                let effortSubtitle = activeValueId.flatMap { id -> String? in
                    let match = primary.values.first(where: { $0.id == id })
                    if let label = match?.label, !label.isEmpty { return label }
                    return id
                }
                var subSections: [UIMenuElement] = []
                for parameter in nonEmptyParams {
                    let heading = parameter.id == "reasoningEffort"
                        ? "Thinking effort"
                        : (parameter.label.isEmpty ? parameter.id : parameter.label)
                    let selectedParamId = isSelectedModel
                        ? (configState.modelParameters[parameter.id] ?? parameter.defaultId)
                        : nil
                    let actions = parameter.values.map { value in
                        UIAction(
                            title: value.label.isEmpty ? value.id : value.label,
                            state: (isSelectedModel && selectedParamId == value.id) ? .on : .off
                        ) { [weak self] _ in
                            self?.viewModel.setModel(model.id, parameterId: parameter.id, valueId: value.id)
                        }
                    }
                    subSections.append(UIMenu(title: heading, options: .displayInline, children: actions))
                }
                let title = effortSubtitle.map { "\(modelDisplayName)  \($0)" } ?? modelDisplayName
                return UIMenu(
                    title: title,
                    image: isSelectedModel ? UIImage(systemName: "checkmark") : nil,
                    children: subSections
                )
            }

            let providerNames = configState.models.compactMap(ChatViewModel.providerLabel(for:))
            if Set(providerNames).count >= 2 {
                var groupOrder: [String] = []
                var buckets: [String: [ModelOptionDto]] = [:]
                for model in configState.models {
                    let key = ChatViewModel.providerLabel(for: model) ?? "其他"
                    if buckets[key] == nil {
                        groupOrder.append(key)
                        buckets[key] = []
                    }
                    buckets[key]?.append(model)
                }
                for key in groupOrder {
                    let items = (buckets[key] ?? []).map(makeModelElement)
                    modelChildren.append(UIMenu(title: key, options: .displayInline, children: items))
                }
            } else {
                for model in configState.models {
                    modelChildren.append(makeModelElement(model))
                }
            }
            if configState.model != nil {
                let resetModelAction = UIAction(title: "恢复 Runtime 默认") { [weak self] _ in
                    self?.viewModel.setModel(nil)
                }
                modelChildren.append(UIMenu(options: .displayInline, children: [resetModelAction]))
            }
        }

        let modelMenu = UIMenu(
            title: "模型：\(viewModel.modelLabel)",
            children: modelChildren
        )
        var permissionSettingsAttributes: UIAction.Attributes = []
        if state.sessionId == nil {
            permissionSettingsAttributes = .disabled
        }
        let permissionSettings = UIAction(
            title: "权限设置",
            attributes: permissionSettingsAttributes
        ) { [weak self] _ in
            self?.presentPermissionSettings()
        }

        var tasksAttributes: UIAction.Attributes = []
        if state.sessionId == nil {
            tasksAttributes = .disabled
        }
        let tasksAction = UIAction(
            title: "定时任务",
            attributes: tasksAttributes
        ) { [weak self] _ in
            self?.openSessionTasks()
        }

        var topSections: [UIMenu] = []
        if state.sessionId != nil {
            let overviewAction = UIAction(title: "会话概览") { [weak self] _ in
                self?.presentOverview()
            }
            topSections.append(UIMenu(options: .displayInline, children: [overviewAction]))
        }
        if let directId = agentState.directAgentId, state.sessionId != nil {
            let resetAttr: UIAction.Attributes = state.streaming ? .disabled : []
            let resetAction = UIAction(
                title: "清空上下文",
                attributes: resetAttr
            ) { [weak self] _ in
                self?.confirmDirectReset(agentId: directId)
            }
            var clearAttr: UIAction.Attributes = [.destructive]
            if state.streaming || agentState.deletingSession {
                clearAttr.insert(.disabled)
            }
            let clearAction = UIAction(
                title: "清空聊天记录",
                attributes: clearAttr
            ) { [weak self] _ in
                self?.confirmDirectClearHistory()
            }
            topSections.append(UIMenu(options: .displayInline, children: [resetAction, clearAction]))
        } else if agentState.directAgentId == nil, agentState.agentsSupported, state.sessionId != nil {
            let assistantsAction = UIAction(
                title: "Bots：\(agentState.sessionAgents.count) 个"
            ) { [weak self] _ in
                self?.presentAssistants()
            }
            topSections.append(UIMenu(options: .displayInline, children: [assistantsAction]))
        }
        if quickPromptState.supported, (state.sessionId != nil || agentState.directAgentId != nil) {
            let quickPromptsAction = UIAction(title: "快捷输入") { [weak self] _ in
                self?.presentQuickPrompts()
            }
            topSections.append(UIMenu(options: .displayInline, children: [quickPromptsAction]))
        }

        let permissionSection: UIMenu
        if isDirectReadOnlyBot {
            let lockedAction = UIAction(
                title: "Read-only（Bot 只读已锁定）",
                subtitle: "该 Bot 在 Bot 管理页设为只读；如需修改代码请前往 Bot 管理切换为可写。",
                attributes: .disabled,
                state: .on
            ) { _ in }
            permissionSection = UIMenu(title: "权限模式", options: .displayInline, children: [lockedAction])
        } else {
            permissionSection = UIMenu(title: "权限模式", options: .displayInline, children: permissionActions)
        }

        let menu = UIMenu(children: topSections + [
            permissionSection,
            modelMenu,
            UIMenu(title: "记忆", options: .displayInline, children: [memoryMenu]),
            UIMenu(options: .displayInline, children: [tasksAction, permissionSettings]),
        ])

        let item = UIBarButtonItem(
            title: nil,
            image: UIImage(
                systemName: "slider.horizontal.3",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .regular)
            ),
            primaryAction: nil,
            menu: menu
        )
        item.accessibilityLabel = "会话设置"
        navigationItem.rightBarButtonItems = [item]
    }

    private func presentOverview() {
        let sheet = SessionOverviewSheetViewController(viewModel: viewModel)
        let navigation = UINavigationController(rootViewController: sheet)
        navigation.modalPresentationStyle = .pageSheet
        if let presentation = navigation.sheetPresentationController {
            presentation.detents = [.medium(), .large()]
            presentation.prefersGrabberVisible = true
        }
        present(navigation, animated: true)
    }

    private func presentAssistants() {
        // 打开时顺手刷新候选池：用户可能刚在别处建过新 agent。
        viewModel.refreshWorkspaceAgents()
        let sheet = AssistantSheetViewController(viewModel: viewModel)
        let navigation = UINavigationController(rootViewController: sheet)
        navigation.modalPresentationStyle = .pageSheet
        if let presentation = navigation.sheetPresentationController {
            presentation.detents = [.medium(), .large()]
            presentation.prefersGrabberVisible = true
        }
        present(navigation, animated: true)
    }

    private func updateQuickPromptBar() {
        let isDirect = viewModel.roomAgents.state.directAgentId != nil
        let quickPromptState = viewModel.quickPrompts.state
        let scopeKey = viewModel.quickPromptScopeKey
        if scopeKey != lastQuickPromptScopeKey {
            lastQuickPromptScopeKey = scopeKey
            quickPromptBarVisible = scopeKey.map {
                QuickPromptPreferences.isBarVisible(scopeKey: $0, defaultVisible: isDirect)
            } ?? isDirect
        }
        let shouldShow = quickPromptState.supported
            && scopeKey != nil
            && quickPromptBarVisible
            && (!quickPromptState.prompts.isEmpty || isDirect)
        quickPromptBar.isHidden = !shouldShow
        if shouldShow {
            quickPromptBar.configure(prompts: quickPromptState.prompts)
        }
    }

    private func presentQuickPrompts() {
        guard let scopeKey = viewModel.quickPromptScopeKey else { return }
        viewModel.loadQuickPrompts()
        let agentState = viewModel.roomAgents.state
        let isDirect = agentState.directAgentId != nil
        let botName = agentState.directAgentName?.isEmpty == false
            ? agentState.directAgentName!
            : "当前 Bot"
        let desc = isDirect
            ? "绑定到「\(botName)」，清空聊天记录后仍会保留。"
            : "绑定到当前会话，仅在本会话内生效。"
        let sheet = QuickPromptsViewController(
            viewModel: viewModel,
            scopeDescription: desc,
            barVisible: quickPromptBarVisible
        )
        sheet.onPick = { [weak self] prompt in
            self?.inputBar.setText(prompt.content)
        }
        sheet.onToggleBarVisible = { [weak self] visible in
            guard let self else { return }
            self.quickPromptBarVisible = visible
            QuickPromptPreferences.setBarVisible(visible, scopeKey: scopeKey)
            self.updateQuickPromptBar()
        }
        let navigation = UINavigationController(rootViewController: sheet)
        navigation.modalPresentationStyle = .pageSheet
        if let presentation = navigation.sheetPresentationController {
            presentation.detents = [.medium(), .large()]
            presentation.prefersGrabberVisible = true
        }
        present(navigation, animated: true)
    }

    private func presentForwardSheet(speakerName: String?, conclusion: String) {
        let sheet = ForwardMessageViewController(
            viewModel: viewModel,
            speakerName: speakerName,
            initialConclusion: conclusion
        )
        sheet.onForwarded = { [weak self] target, jump in
            guard let self else { return }
            if jump {
                let nextVM = ChatViewModel(
                    sessionId: target.id,
                    workspaceId: target.workspaceId,
                    runtime: target.runtime,
                    permissionMode: target.permissionMode,
                    title: target.directAgentName ?? target.title
                )
                let nextVC = ChatViewController(viewModel: nextVM)
                self.navigationController?.pushViewController(nextVC, animated: true)
            } else {
                let label = (target.directAgentName?.isEmpty == false ? target.directAgentName : nil)
                    ?? (target.title?.isEmpty == false ? target.title : nil)
                    ?? "目标会话"
                self.showVoiceToast("已发送到「\(label)」")
            }
        }
        let navigation = UINavigationController(rootViewController: sheet)
        navigation.modalPresentationStyle = .pageSheet
        if let presentation = navigation.sheetPresentationController {
            presentation.detents = [.medium(), .large()]
            presentation.prefersGrabberVisible = true
        }
        present(navigation, animated: true)
    }

    private func confirmDirectReset(agentId: String) {
        let directName = viewModel.roomAgents.state.directAgentName
        let botName = (directName?.isEmpty == false ? directName : nil) ?? "该 Bot"
        let alert = UIAlertController(
            title: "清空「\(botName)」的上下文？",
            message: "界面里的聊天记录会保留，但电脑端对应 runtime 的原生会话记录会被不可恢复地删除，下次发送消息将从全新上下文开始。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "清空上下文", style: .destructive) { [weak self] _ in
            self?.viewModel.resetAgentContext(agentId)
        })
        present(alert, animated: true)
    }

    private func confirmDirectClearHistory() {
        let directName = viewModel.roomAgents.state.directAgentName
        let botName = (directName?.isEmpty == false ? directName : nil) ?? "该 Bot"
        let alert = UIAlertController(
            title: "清空与「\(botName)」的聊天记录？",
            message: "这会永久删除该 Bot 对话中的全部历史消息、附件以及电脑端对应的 runtime 原生会话记录，并从空白状态重新开始，且不可恢复。Bot 本身与快捷输入会保留。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "清空记录", style: .destructive) { [weak self] _ in
            guard let self else { return }
            Task {
                if await self.viewModel.deleteCurrentSession() == .deletedSession {
                    self.navigationController?.popViewController(animated: true)
                }
            }
        })
        present(alert, animated: true)
    }

    private func openSessionTasks() {
        guard let sessionId = viewModel.state.sessionId else { return }
        let controller = TasksViewController(
            viewModel: ScheduledTasksViewModel(sessionFilterId: sessionId),
            screenTitle: "本会话定时任务"
        )
        navigationController?.pushViewController(controller, animated: true)
    }

    private func presentPermissionSettings() {
        guard let sessionId = viewModel.state.sessionId else { return }
        let configState = viewModel.config.state
        let agentState = viewModel.roomAgents.state
        let isDirectReadOnlyBot = agentState.directAgentId.map { id in
            agentState.sessionAgents.first(where: { $0.id == id })?.readOnly
                ?? agentState.workspaceAgents.first(where: { $0.id == id })?.readOnly
                ?? false
        } ?? false

        let permissions = SessionPermissionsViewController(
            sessionId: sessionId,
            runtime: configState.runtime,
            bypassAllowed: configState.bypassAllowed,
            lockedReadOnly: isDirectReadOnlyBot
        )
        permissions.onModeChanged = { [weak self] mode in
            self?.viewModel.applyPermissionMode(mode)
        }

        let navigation = UINavigationController(rootViewController: permissions)
        navigation.modalPresentationStyle = .pageSheet
        if let presentation = navigation.sheetPresentationController {
            presentation.detents = [.medium(), .large()]
            presentation.prefersGrabberVisible = true
        }
        present(navigation, animated: true)
    }

    // MARK: - Permissions

    private func updatePermissionAlert(_ permissionState: PermissionQueueController.State) {
        let permission = permissionState.permission
        guard !dismissingPermission else { return }
        if permission?.permissionId != presentedPermissionID, let existing = permissionAlert {
            permissionAlert = nil
            presentedPermissionID = nil
            // UIAlertController may already have dismissed itself after an action.
            // Only wait for a dismissal completion while it still has a presenter.
            if existing.presentingViewController != nil {
                dismissingPermission = true
                existing.dismiss(animated: true) { [weak self] in
                    guard let self else { return }
                    self.dismissingPermission = false
                    self.updatePermissionAlert(self.viewModel.permissions.state)
                }
                return
            }
        }
        guard let permission else {
            presentedPermissionID = nil
            return
        }
        if permission.permissionId == presentedPermissionID {
            if let navigation = permissionAlert as? UINavigationController,
               let input = navigation.viewControllers.first as? UserInputViewController {
                input.update(
                    submitting: permissionState.submittingPermissionId == permission.permissionId,
                    error: permissionState.permissionError
                )
            }
            return
        }
        presentPermission(permission, state: permissionState)
    }

    private func presentPermission(_ permission: PendingPermission, state permissionState: PermissionQueueController.State) {
        guard view.window != nil, presentedViewController == nil else { return }
        presentedPermissionID = permission.permissionId

        if permission.toolName == "UserInput" {
            let input = UserInputViewController(input: permission.toolInput)
            input.onDecision = { [weak self] decision, response in
                self?.viewModel.decidePermission(
                    decision, permissionId: permission.permissionId, response: response
                )
            }
            let navigation = UINavigationController(rootViewController: input)
            navigation.isModalInPresentation = true
            navigation.sheetPresentationController?.detents = [.large()]
            permissionAlert = navigation
            input.update(
                submitting: permissionState.submittingPermissionId == permission.permissionId,
                error: permissionState.permissionError
            )
            present(navigation, animated: true)
            return
        }

        let allowAllDisallowed = Self.isAllowAllDisallowed(
            toolName: permission.toolName,
            toolInput: permission.toolInput
        )
        let alert = UIAlertController(
            title: "\(permission.toolName) 请求权限",
            message: describeToolInput(permission.toolInput),
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "允许", style: .default) { [weak self] _ in
            self?.viewModel.decidePermission("allow", permissionId: permission.permissionId)
        })
        if !allowAllDisallowed {
            alert.addAction(UIAlertAction(title: "全部允许", style: .default) { [weak self] _ in
                self?.viewModel.decidePermission("allow_all", permissionId: permission.permissionId)
            })
        }
        alert.addAction(UIAlertAction(title: "拒绝", style: .destructive) { [weak self] _ in
            self?.viewModel.decidePermission("deny", permissionId: permission.permissionId)
        })

        permissionAlert = alert
        present(alert, animated: true)
    }

    private static let noAllowAllTools: Set<String> = [
        "space_delete_bot",
        "space_delete_doc",
        "space_delete_skill",
        "space_delete_session",
        "space_update_workspace_settings",
        "space_apply_template",
        "mcp__paboot_memory__memory_forget",
    ]

    private static func isAllowAllDisallowed(toolName: String, toolInput: JSONValue?) -> Bool {
        if noAllowAllTools.contains(toolName) { return true }
        if toolName == "save_skill",
           case .object(let map) = toolInput,
           case .string(let scope) = map["scope"] {
            return scope == "user"
        }
        return false
    }

    private func describeToolInput(_ input: JSONValue?) -> String {
        guard let input,
              let data = try? JSONEncoder().encode(input),
              let text = String(data: data, encoding: .utf8) else {
            return "允许 agent 执行此操作。"
        }
        return String(text.prefix(1_000))
    }

    // MARK: - Errors

    private func presentError(_ message: String, needsReconnect: Bool) {
        guard message != lastPresentedError, presentedViewController == nil else { return }
        lastPresentedError = message

        // A failed decision leaves the permission pending; allow it to be presented again
        // once this error alert is dismissed.
        if viewModel.permissions.state.permission != nil {
            presentedPermissionID = nil
            permissionAlert = nil
        }

        let alert = UIAlertController(title: "出错了", message: message, preferredStyle: .alert)
        if needsReconnect {
            alert.addAction(UIAlertAction(title: "重新连接", style: .default) { _ in
                AppRouter.shared.showConnect()
            })
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { [weak self] _ in
                guard let self else { return }
                self.renderAll()
            })
        } else {
            alert.addAction(UIAlertAction(title: "好", style: .default) { [weak self] _ in
                guard let self else { return }
                self.renderAll()
            })
        }
        present(alert, animated: true)
    }
}

extension ChatViewController: UITableViewDelegate {
    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        guard scrollView === tableView else { return true }
        // A status-bar tap scrolls without dragging or decelerating; treat it as
        // a user scroll so the next layout or render does not snap back.
        isFollowingBottom = false
        jumpButton.isHidden = lastMessageIDs.isEmpty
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
        jumpButton.isHidden = isFollowingBottom || lastMessageIDs.isEmpty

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
