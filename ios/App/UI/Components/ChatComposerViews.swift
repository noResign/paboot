import UIKit

struct MentionCandidate: Equatable {
    let id: String
    let name: String
}

/// Bottom composer: attachments row + text field + add/send buttons.
final class ChatInputBar: UIView {
    var onSend: ((String) -> Void)?
    var onStop: (() -> Void)?
    var onAddImage: (() -> Void)?
    var onRemoveAttachment: ((String) -> Void)?
    var onMicPress: (() -> Void)?
    var onMicRelease: (() -> Void)?
    var onMicCancel: (() -> Void)?
    var onMicCancelArmed: ((Bool) -> Void)?
    /// Called whenever the `@` mention candidate list under the caret changes.
    var onMentionCandidatesChanged: (([MentionCandidate], @escaping (String) -> Void) -> Void)?

    private let textField = UITextField()
    private let actionButton = UIButton(type: .system)
    private let attachButton = UIButton(type: .system)
    private let micButton = UIButton(type: .system)
    private var micPressed = false
    private var micArmed = false
    private var micStartY: CGFloat = 0
    private let attachmentsScroll = UIScrollView()
    private let attachmentsStack = UIStackView()
    private var attachmentsHeight: NSLayoutConstraint!
    private var mentionAgents: [MentionCandidate] = []
    private var hasUploadedAttachment = false
    private var isUploadingAttachment = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        translatesAutoresizingMaskIntoConstraints = false
        backgroundColor = .clear

        let fieldContainer = UIView()
        fieldContainer.backgroundColor = .clear
        fieldContainer.layer.cornerRadius = 18
        fieldContainer.translatesAutoresizingMaskIntoConstraints = false

        textField.placeholder = "输入指令…"
        textField.font = Typography.body
        textField.textColor = Theme.Colors.textPrimary
        textField.tintColor = Theme.Colors.primary
        textField.returnKeyType = .send
        textField.delegate = self
        textField.addTarget(self, action: #selector(textChanged), for: .editingChanged)
        textField.translatesAutoresizingMaskIntoConstraints = false
        fieldContainer.addSubview(textField)

        attachButton.setImage(
            UIImage(
                systemName: "plus",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
            ),
            for: .normal
        )
        attachButton.tintColor = Theme.Colors.textSecondary
        attachButton.translatesAutoresizingMaskIntoConstraints = false
        attachButton.addAction(
            UIAction { [weak self] _ in self?.onAddImage?() },
            for: .touchUpInside
        )
        attachButton.accessibilityLabel = "添加图片"

        micButton.setImage(
            UIImage(
                systemName: "mic",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
            ),
            for: .normal
        )
        micButton.tintColor = Theme.Colors.textSecondary
        micButton.translatesAutoresizingMaskIntoConstraints = false
        micButton.accessibilityLabel = "按住说话"
        let micPress = UILongPressGestureRecognizer(
            target: self,
            action: #selector(handleMicPress(_:))
        )
        micPress.minimumPressDuration = 0
        micPress.cancelsTouchesInView = false
        micButton.addGestureRecognizer(micPress)

        actionButton.layer.cornerRadius = 22
        actionButton.tintColor = Theme.Colors.onPrimary
        actionButton.translatesAutoresizingMaskIntoConstraints = false
        actionButton.addAction(
            UIAction { [weak self] _ in self?.handleAction() },
            for: .touchUpInside
        )

        attachmentsStack.axis = .horizontal
        attachmentsStack.spacing = 6
        attachmentsStack.translatesAutoresizingMaskIntoConstraints = false
        attachmentsScroll.showsHorizontalScrollIndicator = false
        attachmentsScroll.translatesAutoresizingMaskIntoConstraints = false
        // Hide the empty row entirely: a zero-height arranged subview still
        // contributes the stack's 8pt spacing and pushes the input row down.
        attachmentsScroll.isHidden = true
        attachmentsScroll.addSubview(attachmentsStack)

        // Field first: attach/mic hug the right edge and give way to send on input.
        let row = UIStackView(arrangedSubviews: [fieldContainer, attachButton, micButton, actionButton])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = Spacing.xs
        row.translatesAutoresizingMaskIntoConstraints = false

        let contentStack = UIStackView(arrangedSubviews: [attachmentsScroll, row])
        contentStack.axis = .vertical
        contentStack.spacing = Spacing.xs
        contentStack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(contentStack)

        attachmentsHeight = attachmentsScroll.heightAnchor.constraint(equalToConstant: 0)
        NSLayoutConstraint.activate([
            attachmentsHeight,
            contentStack.topAnchor.constraint(equalTo: topAnchor),
            contentStack.bottomAnchor.constraint(equalTo: bottomAnchor),
            contentStack.leadingAnchor.constraint(equalTo: leadingAnchor),
            contentStack.trailingAnchor.constraint(equalTo: trailingAnchor),

            attachmentsStack.topAnchor.constraint(equalTo: attachmentsScroll.contentLayoutGuide.topAnchor),
            attachmentsStack.bottomAnchor.constraint(equalTo: attachmentsScroll.contentLayoutGuide.bottomAnchor),
            attachmentsStack.leadingAnchor.constraint(equalTo: attachmentsScroll.contentLayoutGuide.leadingAnchor),
            attachmentsStack.trailingAnchor.constraint(equalTo: attachmentsScroll.contentLayoutGuide.trailingAnchor),
            attachmentsStack.heightAnchor.constraint(equalTo: attachmentsScroll.frameLayoutGuide.heightAnchor),

            attachButton.widthAnchor.constraint(equalToConstant: 36),
            attachButton.heightAnchor.constraint(equalToConstant: 44),
            micButton.widthAnchor.constraint(equalToConstant: 36),
            micButton.heightAnchor.constraint(equalToConstant: 44),
            fieldContainer.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            textField.leadingAnchor.constraint(equalTo: fieldContainer.leadingAnchor, constant: Spacing.sm),
            textField.trailingAnchor.constraint(equalTo: fieldContainer.trailingAnchor, constant: -Spacing.sm),
            textField.topAnchor.constraint(equalTo: fieldContainer.topAnchor),
            textField.bottomAnchor.constraint(equalTo: fieldContainer.bottomAnchor),

            actionButton.widthAnchor.constraint(equalToConstant: 44),
            actionButton.heightAnchor.constraint(equalToConstant: 44),
        ])

        updateAction()
        updateEnabled()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private var isStreaming = false

    func setStreaming(_ streaming: Bool) {
        isStreaming = streaming
        updateAction()
        updateEnabled()
    }

    func setMentionAgents(_ agents: [MentionCandidate]) {
        guard agents != mentionAgents else { return }
        mentionAgents = agents
        textField.placeholder = agents.count > 1 ? "输入指令，@ 可指定 Bot…" : "输入指令…"
        updateMentions()
    }

    func setAttachments(_ drafts: [ChatAttachmentDraft]) {
        for view in attachmentsStack.arrangedSubviews {
            attachmentsStack.removeArrangedSubview(view)
            view.removeFromSuperview()
        }
        // A hidden arranged subview collapses its spacing too, which keeps the
        // input row centered in the bar when there are no attachments.
        attachmentsScroll.isHidden = drafts.isEmpty
        attachmentsHeight.constant = drafts.isEmpty ? 0 : 64
        hasUploadedAttachment = drafts.contains { $0.remoteId != nil }
        isUploadingAttachment = drafts.contains { $0.uploading }
        attachButton.isEnabled = drafts.count < 8 && !isUploadingAttachment
        attachButton.alpha = attachButton.isEnabled ? 1 : 0.4

        for draft in drafts {
            attachmentsStack.addArrangedSubview(makeAttachmentChip(draft))
        }
        updateEnabled()
    }

    private func makeAttachmentChip(_ draft: ChatAttachmentDraft) -> UIView {
        let box = UIView()
        box.backgroundColor = Theme.Colors.surface2
        box.layer.cornerRadius = 10
        box.clipsToBounds = true
        box.translatesAutoresizingMaskIntoConstraints = false

        let imageView = UIImageView(image: UIImage(data: draft.previewData))
        imageView.contentMode = .scaleAspectFill
        imageView.clipsToBounds = true
        imageView.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(imageView)

        let open = UIButton(type: .custom)
        open.translatesAutoresizingMaskIntoConstraints = false
        open.accessibilityLabel = "查看大图"
        open.addAction(
            UIAction { [weak self] _ in self?.presentPreview(draft) },
            for: .touchUpInside
        )
        box.addSubview(open)

        let remove = UIButton(type: .system)
        remove.setImage(UIImage(systemName: "xmark.circle.fill"), for: .normal)
        remove.tintColor = .white
        remove.translatesAutoresizingMaskIntoConstraints = false
        remove.addAction(
            UIAction { [weak self] _ in self?.onRemoveAttachment?(draft.id) },
            for: .touchUpInside
        )
        box.addSubview(remove)

        if draft.uploading {
            let spinner = UIActivityIndicatorView(style: .medium)
            spinner.color = .white
            spinner.startAnimating()
            spinner.translatesAutoresizingMaskIntoConstraints = false
            box.addSubview(spinner)
            NSLayoutConstraint.activate([
                spinner.centerXAnchor.constraint(equalTo: box.centerXAnchor),
                spinner.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            ])
        }

        NSLayoutConstraint.activate([
            box.widthAnchor.constraint(equalToConstant: 64),
            box.heightAnchor.constraint(equalToConstant: 64),
            imageView.topAnchor.constraint(equalTo: box.topAnchor),
            imageView.bottomAnchor.constraint(equalTo: box.bottomAnchor),
            imageView.leadingAnchor.constraint(equalTo: box.leadingAnchor),
            imageView.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            open.topAnchor.constraint(equalTo: box.topAnchor),
            open.bottomAnchor.constraint(equalTo: box.bottomAnchor),
            open.leadingAnchor.constraint(equalTo: box.leadingAnchor),
            open.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            remove.topAnchor.constraint(equalTo: box.topAnchor, constant: 2),
            remove.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -2),
            remove.widthAnchor.constraint(equalToConstant: 20),
            remove.heightAnchor.constraint(equalToConstant: 20),
        ])
        return box
    }

    private func presentPreview(_ draft: ChatAttachmentDraft) {
        guard let image = UIImage(data: draft.previewData) else { return }
        guard let host = owningViewController else { return }
        let controller = ChatAttachmentPreviewViewController(image: image)
        controller.modalPresentationStyle = .overFullScreen
        controller.modalTransitionStyle = .crossDissolve
        host.present(controller, animated: true)
    }

    private var owningViewController: UIViewController? {
        var responder: UIResponder? = self
        while let current = responder {
            if let controller = current as? UIViewController { return controller }
            responder = current.next
        }
        return nil
    }

    @objc private func textChanged() {
        updateAction()
        updateEnabled()
        updateMentions()
    }

    private func currentMentionToken() -> (start: Int, end: Int, query: String)? {
        let text = textField.text ?? ""
        guard !text.isEmpty else { return nil }
        let caretOffset: Int
        if let range = textField.selectedTextRange {
            caretOffset = textField.offset(from: textField.beginningOfDocument, to: range.start)
        } else {
            caretOffset = text.utf16.count
        }
        let clamped = max(0, min(caretOffset, text.utf16.count))
        let prefix = String(text.utf16.prefix(clamped)) ?? ""
        guard let atIdx = prefix.lastIndex(of: "@") else { return nil }
        let query = String(prefix[prefix.index(after: atIdx)...])
        if query.count > 40 || query.contains(where: { $0.isWhitespace }) { return nil }
        if atIdx > prefix.startIndex {
            let prev = prefix[prefix.index(before: atIdx)]
            if prev.isLetter || prev.isNumber || prev == "_" { return nil }
        }
        let startUtf16 = prefix[..<atIdx].utf16.count
        return (startUtf16, clamped, query)
    }

    private func updateMentions() {
        guard let token = currentMentionToken(), !mentionAgents.isEmpty else {
            onMentionCandidatesChanged?([], { _ in })
            return
        }
        let q = token.query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let matches = mentionAgents.filter { q.isEmpty || $0.name.lowercased().contains(q) }
        onMentionCandidatesChanged?(matches) { [weak self] name in
            self?.insertMention(name, token: token)
        }
    }

    private func insertMention(_ name: String, token: (start: Int, end: Int, query: String)) {
        let current = (textField.text ?? "") as NSString
        guard token.start >= 0, token.end <= current.length, token.start <= token.end else { return }
        let inserted = "@\(name) "
        let updated = current.replacingCharacters(
            in: NSRange(location: token.start, length: token.end - token.start),
            with: inserted
        )
        textField.text = updated
        let nextOffset = token.start + (inserted as NSString).length
        if let pos = textField.position(from: textField.beginningOfDocument, offset: nextOffset) {
            textField.selectedTextRange = textField.textRange(from: pos, to: pos)
        }
        updateAction()
        updateEnabled()
        updateMentions()
    }

    @objc private func handleMicPress(_ gesture: UILongPressGestureRecognizer) {
        switch gesture.state {
        case .began:
            micPressed = true
            micArmed = false
            micStartY = gesture.location(in: self).y
            onMicCancelArmed?(false)
            onMicPress?()
        case .changed:
            guard micPressed else { return }
            let armed = micStartY - gesture.location(in: self).y > 50
            if armed != micArmed {
                micArmed = armed
                onMicCancelArmed?(armed)
            }
        case .ended:
            guard micPressed else { return }
            micPressed = false
            let cancelled = micArmed || micStartY - gesture.location(in: self).y > 50
            micArmed = false
            onMicCancelArmed?(false)
            setRecording(false)
            if cancelled { onMicCancel?() } else { onMicRelease?() }
        case .cancelled, .failed:
            guard micPressed else { return }
            micPressed = false
            micArmed = false
            onMicCancelArmed?(false)
            setRecording(false)
            onMicCancel?()
        default:
            break
        }
    }

    func setRecording(_ recording: Bool) {
        micButton.setImage(
            UIImage(
                systemName: recording ? "mic.fill" : "mic",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
            ),
            for: .normal
        )
        micButton.tintColor = recording ? Theme.Colors.error : Theme.Colors.textSecondary
        micButton.accessibilityLabel = recording ? "松开结束" : "按住说话"
    }

    func setMicEnabled(_ enabled: Bool) {
        micButton.isEnabled = enabled
        micButton.alpha = enabled ? 1 : 0.4
    }

    /// Append transcript text without sending. Cursor moves to the end.
    func appendText(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let existing = textField.text ?? ""
        var separator = ""
        if let last = existing.last, let first = trimmed.first,
           last.isASCII, first.isASCII,
           (last.isLetter || last.isNumber), (first.isLetter || first.isNumber) {
            separator = " "
        }
        textField.text = existing + separator + trimmed
        let end = textField.endOfDocument
        textField.selectedTextRange = textField.textRange(from: end, to: end)
        updateEnabled()
    }

    /// Replace input text (used when picking a quick prompt) and move cursor to the end.
    func setText(_ text: String) {
        textField.text = text
        let end = textField.endOfDocument
        textField.selectedTextRange = textField.textRange(from: end, to: end)
        updateEnabled()
        textField.becomeFirstResponder()
    }

    private func handleAction() {
        let hasText = !(textField.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        let sendable = hasText || hasUploadedAttachment
        if sendable {
            send()
        } else if isStreaming {
            onStop?()
        }
    }

    private func send() {
        let text = textField.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard (!text.isEmpty || hasUploadedAttachment), !isUploadingAttachment else { return }
        textField.text = ""
        updateAction()
        updateEnabled()
        updateMentions()
        onSend?(text)
    }

    private func updateAction() {
        let hasText = !(textField.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        let sendable = hasText || hasUploadedAttachment
        let showStop = isStreaming && !sendable
        let imageName = showStop ? "stop.fill" : "arrow.up"
        actionButton.setImage(
            UIImage(
                systemName: imageName,
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
            ),
            for: .normal
        )
        actionButton.backgroundColor = showStop ? Theme.Colors.surface2 : Theme.Colors.primarySubtle
        actionButton.tintColor = showStop ? Theme.Colors.textPrimary : Theme.Colors.primaryDeep
        actionButton.accessibilityLabel = showStop ? "停止" : "发送"
    }

    private func updateEnabled() {
        let hasText = !(textField.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        let sendable = hasText || hasUploadedAttachment
        // Attach + mic sit at the right edge; typing swaps them for the send button,
        // which keeps the text area uncluttered.
        attachButton.isHidden = hasText
        micButton.isHidden = hasText
        actionButton.isHidden = !isStreaming && !sendable
        actionButton.isEnabled = (isStreaming && !sendable) || (sendable && !isUploadingAttachment)
        actionButton.alpha = actionButton.isEnabled ? 1 : 0.4
    }
}

extension ChatInputBar: UITextFieldDelegate {
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        textField.resignFirstResponder()
        send()
        return true
    }
}

/// Floating `@` mention bar positioned above the bottom composer capsule.
final class ChatMentionOverlayView: UIView {
    private let scrollView = UIScrollView()
    private let stackView = UIStackView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        translatesAutoresizingMaskIntoConstraints = false
        isHidden = true
        backgroundColor = .clear

        let card = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
        card.translatesAutoresizingMaskIntoConstraints = false
        card.layer.cornerRadius = 16
        card.layer.cornerCurve = .continuous
        card.clipsToBounds = true
        addSubview(card)

        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.12
        layer.shadowRadius = 10
        layer.shadowOffset = CGSize(width: 0, height: 3)

        scrollView.showsHorizontalScrollIndicator = false
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        card.contentView.addSubview(scrollView)

        stackView.axis = .horizontal
        stackView.spacing = 8
        stackView.alignment = .center
        stackView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(stackView)

        NSLayoutConstraint.activate([
            card.topAnchor.constraint(equalTo: topAnchor),
            card.bottomAnchor.constraint(equalTo: bottomAnchor),
            card.leadingAnchor.constraint(equalTo: leadingAnchor),
            card.trailingAnchor.constraint(equalTo: trailingAnchor),

            scrollView.topAnchor.constraint(equalTo: card.contentView.topAnchor, constant: 8),
            scrollView.bottomAnchor.constraint(equalTo: card.contentView.bottomAnchor, constant: -8),
            scrollView.leadingAnchor.constraint(equalTo: card.contentView.leadingAnchor, constant: 10),
            scrollView.trailingAnchor.constraint(equalTo: card.contentView.trailingAnchor, constant: -10),
            scrollView.heightAnchor.constraint(equalToConstant: 30),

            stackView.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            stackView.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
            stackView.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor),
            stackView.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor),
            stackView.heightAnchor.constraint(equalTo: scrollView.frameLayoutGuide.heightAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func update(candidates: [MentionCandidate], onPick: @escaping (String) -> Void) {
        for view in stackView.arrangedSubviews {
            stackView.removeArrangedSubview(view)
            view.removeFromSuperview()
        }
        guard !candidates.isEmpty else {
            isHidden = true
            return
        }
        isHidden = false
        for agent in candidates {
            let button = UIButton(type: .system)
            button.setTitle("@\(agent.name)", for: .normal)
            button.titleLabel?.font = Typography.caption
            button.setTitleColor(Theme.Colors.primaryDeep, for: .normal)
            button.backgroundColor = Theme.Colors.primarySubtle
            button.layer.cornerRadius = 14
            button.contentEdgeInsets = UIEdgeInsets(top: 5, left: 10, bottom: 5, right: 10)
            button.addAction(
                UIAction { _ in onPick(agent.name) },
                for: .touchUpInside
            )
            stackView.addArrangedSubview(button)
        }
    }
}
/// Two modes share one footprint; swapping content never changes transcript height.
final class ChatBottomBar: UIView {
    enum Mode { case input, navigation }
    enum Destination: Int { case sessions, files, tasks, settings }

    let inputBar = ChatInputBar()
    private(set) var mode: Mode = .input
    var onNavigate: ((Destination) -> Void)?
    private let toggleButton = UIButton(type: .system)
    private let navigationRow = UIStackView()
    private let navigationOnly: Bool
    private var navigationButtons: [Destination: UIButton] = [:]
    private var selectedDestination: Destination?
    static let minimumHeight: CGFloat = 64
    static let bottomOffset: CGFloat = 8

    init(navigationOnly: Bool = false) {
        self.navigationOnly = navigationOnly
        super.init(frame: .zero)
        mode = navigationOnly ? .navigation : .input
        translatesAutoresizingMaskIntoConstraints = false
        backgroundColor = .clear
        let material = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial))
        material.translatesAutoresizingMaskIntoConstraints = false
        material.layer.cornerRadius = 28
        material.layer.cornerCurve = .continuous
        material.clipsToBounds = true
        addSubview(material)

        toggleButton.translatesAutoresizingMaskIntoConstraints = false
        toggleButton.accessibilityIdentifier = "chat.bottom.toggle"
        toggleButton.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.setMode(self.mode == .input ? .navigation : .input, animated: true)
        }, for: .touchUpInside)
        material.contentView.addSubview(toggleButton)

        let divider = UIView()
        divider.backgroundColor = Theme.Colors.border
        divider.translatesAutoresizingMaskIntoConstraints = false
        material.contentView.addSubview(divider)
        toggleButton.isHidden = navigationOnly
        divider.isHidden = navigationOnly

        navigationRow.axis = .horizontal
        navigationRow.distribution = .fillEqually
        navigationRow.translatesAutoresizingMaskIntoConstraints = false
        for (destination, title, symbol) in [
            (Destination.sessions, "会话", "bubble.left.and.bubble.right"),
            (.files, "文件", "folder"),
            (.tasks, "任务", "calendar.badge.clock"),
            (.settings, "设置", "gearshape"),
        ] {
            let button = UIButton(type: .system)
            button.configuration = Self.buttonConfiguration(title: title, symbol: symbol)
            button.accessibilityIdentifier = "chat.bottom.\(destination)"
            button.addAction(UIAction { [weak self] _ in
                self?.onNavigate?(destination)
            }, for: .touchUpInside)
            navigationRow.addArrangedSubview(button)
            navigationButtons[destination] = button
        }
        material.contentView.addSubview(navigationRow)
        material.contentView.addSubview(inputBar)

        NSLayoutConstraint.activate([
            heightAnchor.constraint(greaterThanOrEqualToConstant: Self.minimumHeight),
            material.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.xxs),
            material.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -Spacing.xxs),
            material.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Spacing.lg),
            material.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Spacing.lg),
            toggleButton.leadingAnchor.constraint(equalTo: material.contentView.leadingAnchor, constant: Spacing.xxs),
            toggleButton.topAnchor.constraint(equalTo: material.contentView.topAnchor, constant: Spacing.xxs),
            toggleButton.bottomAnchor.constraint(equalTo: material.contentView.bottomAnchor, constant: -Spacing.xxs),
            toggleButton.widthAnchor.constraint(equalToConstant: Layout.minTouchTarget),
            divider.leadingAnchor.constraint(equalTo: toggleButton.trailingAnchor, constant: Spacing.xxs),
            divider.centerYAnchor.constraint(equalTo: material.contentView.centerYAnchor),
            divider.widthAnchor.constraint(equalToConstant: 1),
            divider.heightAnchor.constraint(equalToConstant: 24),
        ])
        // Both views stay constrained even while hidden. UIKit does not collapse
        // ordinary subviews as it would arrangedSubviews in a UIStackView.
        for content in [inputBar as UIView, navigationRow] {
            NSLayoutConstraint.activate([
                content.leadingAnchor.constraint(
                    equalTo: navigationOnly ? material.contentView.leadingAnchor : divider.trailingAnchor,
                    constant: Spacing.xxs
                ),
                content.trailingAnchor.constraint(equalTo: material.contentView.trailingAnchor, constant: -Spacing.xxs),
                content.topAnchor.constraint(equalTo: material.contentView.topAnchor, constant: Spacing.xxs),
                content.bottomAnchor.constraint(equalTo: material.contentView.bottomAnchor, constant: -Spacing.xxs),
            ])
        }
        applyMode()
        setSelectedDestination(.sessions)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setMode(_ mode: Mode, animated: Bool) {
        guard !navigationOnly, self.mode != mode else { return }
        if mode == .navigation { inputBar.endEditing(true) }
        self.mode = mode
        if animated && !UIAccessibility.isReduceMotionEnabled {
            UIView.transition(with: self, duration: 0.18,
                              options: [.transitionCrossDissolve, .beginFromCurrentState, .allowUserInteraction]) {
                self.applyMode()
            }
        } else {
            applyMode()
        }
        // Deliberately do not becomeFirstResponder: returning from Files or toggling
        // the controls should not open the keyboard until the text field is tapped.
    }

    func setSelectedDestination(_ destination: Destination) {
        guard selectedDestination != destination else { return }
        selectedDestination = destination
        for (item, button) in navigationButtons {
            var configuration = button.configuration
            configuration?.baseForegroundColor = item == destination ? Theme.Colors.primary : Theme.Colors.textSecondary
            button.configuration = configuration
            button.accessibilityTraits = item == destination ? [.button, .selected] : [.button]
        }
    }

    private func applyMode() {
        inputBar.isHidden = mode != .input
        navigationRow.isHidden = mode != .navigation
        let symbol = mode == .input ? "square.grid.2x2" : "square.and.pencil"
        var configuration = UIButton.Configuration.plain()
        configuration.image = UIImage(systemName: symbol)
        configuration.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 20)
        configuration.baseForegroundColor = Theme.Colors.textPrimary
        toggleButton.configuration = configuration
        toggleButton.accessibilityLabel = mode == .input ? "切换到导航" : "切换到输入框"
    }

    private static func buttonConfiguration(title: String, symbol: String) -> UIButton.Configuration {
        var configuration = UIButton.Configuration.plain()
        configuration.title = title
        configuration.image = UIImage(systemName: symbol)
        configuration.imagePlacement = .top
        configuration.imagePadding = 2
        configuration.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 18)
        configuration.baseForegroundColor = Theme.Colors.textPrimary
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 2, leading: 2, bottom: 2, trailing: 2)
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var result = attributes
            result.font = UIFont.systemFont(ofSize: 11, weight: .medium)
            return result
        }
        return configuration
    }
}

/// Compact TODO panel shown above the composer.
///
/// A list with work left in it stays up for as long as the agent works, which
/// can be far longer than the user cares to watch. So it can be put away: the
/// dismissal is keyed on the list's content, and only a different list (or a
/// different conversation) brings it back.
final class TodoPanelView: UIView {
    private let headerButton = UIButton(type: .system)
    private let dismissButton = UIButton(type: .system)
    private let rowsStack = UIStackView()
    private var todos: [TodoItem] = []
    private var expanded = true
    /// The list the user put away, identified by its content.
    private var dismissedSignature: String?
    /// Dismissals belong to one conversation (same rule as desktop/Android).
    private var currentSessionId: String?

    /// Keyed by session id: the daemon's uuid, so reaching the same daemon over a
    /// different port or tunnel does not resurrect a strip already put away.
    private static func defaultsKey(_ sessionId: String) -> String {
        "paboot.todoDismissed.\(sessionId)"
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        translatesAutoresizingMaskIntoConstraints = false
        backgroundColor = Theme.Colors.surface
        isHidden = true

        // Title/colour come from the configuration built in `update()`: setting
        // them here would be overridden by it on the first render anyway.
        headerButton.contentHorizontalAlignment = .leading
        headerButton.addAction(
            UIAction { [weak self] _ in self?.toggle() },
            for: .touchUpInside
        )

        // Separate from the fold toggle: that one collapses the detail, this
        // takes the whole strip away.
        dismissButton.setImage(UIImage(systemName: "xmark"), for: .normal)
        dismissButton.tintColor = Theme.Colors.textMuted
        dismissButton.accessibilityLabel = "收起这条待办"
        dismissButton.setContentHuggingPriority(.required, for: .horizontal)
        dismissButton.addAction(
            UIAction { [weak self] _ in self?.dismiss() },
            for: .touchUpInside
        )

        let headerRow = UIStackView(arrangedSubviews: [headerButton, dismissButton])
        headerRow.axis = .horizontal
        headerRow.alignment = .center
        headerRow.spacing = Spacing.xxs

        rowsStack.axis = .vertical
        rowsStack.spacing = Spacing.xxs

        let stack = UIStackView(arrangedSubviews: [headerRow, rowsStack])
        stack.axis = .vertical
        stack.spacing = Spacing.xxs
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.xs),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -Spacing.xs),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Spacing.md),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(_ todos: [TodoItem], sessionId: String? = nil) {
        if sessionId != currentSessionId {
            currentSessionId = sessionId
            // Read the persisted dismissal: coming back to the conversation must
            // not put the same strip in front of the user again.
            dismissedSignature = sessionId.flatMap {
                UserDefaults.standard.string(forKey: Self.defaultsKey($0))
            }
            expanded = true
        }
        self.todos = todos
        // A finished list is noise: once every item is completed the panel must
        // disappear from above the composer (same rule as Android and desktop).
        let allCompleted = !todos.isEmpty && todos.allSatisfy { $0.status == "completed" }
        let putAway = dismissedSignature != nil && dismissedSignature == signature(todos)
        isHidden = todos.isEmpty || allCompleted || putAway
        guard !isHidden else { return }
        update()
    }

    /// Identity of a list = what the agent wrote down, not where each item is.
    /// Ticking an item off is progress on the same list; bringing the strip back
    /// is exactly what dismissing it was meant to stop.
    private func signature(_ todos: [TodoItem]) -> String {
        todos.map(\.content).joined(separator: "\n")
    }

    private func dismiss() {
        let current = signature(todos)
        dismissedSignature = current
        if let sessionId = currentSessionId {
            UserDefaults.standard.set(current, forKey: Self.defaultsKey(sessionId))
        }
        isHidden = true
    }

    private func toggle() {
        expanded.toggle()
        update()
    }

    private func update() {
        let completed = todos.filter { $0.status == "completed" }.count
        // Text plus a trailing chevron: no 展开/收起 words (the strip is narrow,
        // and the arrow already says which way it goes).
        var header = UIButton.Configuration.plain()
        header.title = "任务 \(completed)/\(todos.count)"
        header.image = UIImage(systemName: expanded ? "chevron.up" : "chevron.down")
        header.imagePlacement = .trailing
        header.imagePadding = Spacing.xxs
        header.contentInsets = .zero
        header.baseForegroundColor = Theme.Colors.textSecondary
        header.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 11)
        header.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var result = attributes
            result.font = Typography.caption
            return result
        }
        headerButton.configuration = header
        headerButton.accessibilityHint = expanded ? "收起明细" : "展开明细"
        rowsStack.isHidden = !expanded
        rowsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }

        guard expanded else { return }

        for todo in todos.prefix(6) {
            rowsStack.addArrangedSubview(row(for: todo))
        }
        if todos.count > 6 {
            let more = UILabel()
            more.text = "还有 \(todos.count - 6) 项…"
            more.font = Typography.caption
            more.textColor = Theme.Colors.textMuted
            rowsStack.addArrangedSubview(more)
        }
    }

    private func row(for todo: TodoItem) -> UIView {
        let icon = UIImageView()
        icon.contentMode = .scaleAspectFit
        icon.translatesAutoresizingMaskIntoConstraints = false

        switch todo.status {
        case "completed":
            icon.image = UIImage(systemName: "checkmark.circle.fill")
            icon.tintColor = Theme.Colors.success
        case "in_progress":
            icon.image = UIImage(systemName: "circle.dotted")
            icon.tintColor = Theme.Colors.primary
        default:
            icon.image = UIImage(systemName: "circle")
            icon.tintColor = Theme.Colors.textMuted
        }

        let label = UILabel()
        label.text = todo.content
        label.font = Typography.caption
        label.numberOfLines = 0
        if todo.status == "completed" {
            label.textColor = Theme.Colors.textMuted
            label.attributedText = NSAttributedString(
                string: todo.content,
                attributes: [
                    .font: Typography.caption,
                    .foregroundColor: Theme.Colors.textMuted,
                    .strikethroughStyle: NSUnderlineStyle.single.rawValue,
                ]
            )
        } else {
            label.textColor = Theme.Colors.textSecondary
        }

        let row = UIStackView(arrangedSubviews: [icon, label])
        row.axis = .horizontal
        row.alignment = .top
        row.spacing = Spacing.xs

        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 14),
            icon.heightAnchor.constraint(equalToConstant: 14),
        ])

        return row
    }
}

/// Full-screen tap-to-dismiss preview for a composer image (local draft data, so
/// it does not need the attachment endpoint).
private final class ChatAttachmentPreviewViewController: UIViewController {
    private let image: UIImage

    init(image: UIImage) {
        self.image = image
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let imageView = UIImageView(image: image)
        imageView.contentMode = .scaleAspectFit
        imageView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(imageView)

        NSLayoutConstraint.activate([
            imageView.topAnchor.constraint(equalTo: view.topAnchor, constant: 12),
            imageView.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -12),
            imageView.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 12),
            imageView.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
        ])

        let tap = UITapGestureRecognizer(target: self, action: #selector(close))
        view.addGestureRecognizer(tap)
    }

    @objc private func close() {
        dismiss(animated: true)
    }
}
