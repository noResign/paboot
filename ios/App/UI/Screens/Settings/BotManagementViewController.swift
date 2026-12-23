import Combine
import PabootProtocol
import UIKit

/// Settings → Bots 管理页：查看工作区 Bots、新建/编辑（含只读可写与 1:1 保留天数）、删除。
final class BotManagementViewController: UIViewController {
    private let viewModel: BotManagementViewModel
    private var cancellables = Set<AnyCancellable>()

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let emptyLabel = UILabel()
    private let errorLabel = UILabel()
    private let retryButton = UIButton(type: .system)
    private let listStack = UIStackView()

    init(workspaceId: String?) {
        self.viewModel = BotManagementViewModel(initialWorkspaceId: workspaceId)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Bots"
        view.backgroundColor = Theme.Colors.background
        configureLayout()
        bind()
        Task { await viewModel.load() }
    }

    private func configureLayout() {
        scrollView.alwaysBounceVertical = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false

        contentStack.axis = .vertical
        contentStack.spacing = Spacing.md
        contentStack.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(scrollView)
        scrollView.addSubview(contentStack)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.md),
            contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -Spacing.xl),
            contentStack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.lg),
            contentStack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.lg),
            contentStack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -Spacing.lg * 2),
        ])

        spinner.hidesWhenStopped = true
        contentStack.addArrangedSubview(spinner)

        errorLabel.font = Typography.caption
        errorLabel.textColor = Theme.Colors.error
        errorLabel.numberOfLines = 0
        errorLabel.isHidden = true
        contentStack.addArrangedSubview(errorLabel)

        retryButton.setTitle("重试", for: .normal)
        retryButton.isHidden = true
        retryButton.addAction(UIAction { [weak self] _ in
            Task { await self?.viewModel.load() }
        }, for: .touchUpInside)
        contentStack.addArrangedSubview(retryButton)

        emptyLabel.text = "当前工作区还没有 Bot，点右上角 + 新建"
        emptyLabel.font = Typography.body
        emptyLabel.textColor = Theme.Colors.textSecondary
        emptyLabel.textAlignment = .center
        emptyLabel.numberOfLines = 0
        emptyLabel.isHidden = true
        contentStack.addArrangedSubview(emptyLabel)

        listStack.axis = .vertical
        listStack.spacing = 12
        contentStack.addArrangedSubview(listStack)
    }

    private func bind() {
        viewModel.$state
            .sink { [weak self] state in
                self?.render(state)
            }
            .store(in: &cancellables)
    }

    private func render(_ state: BotManagementViewModel.State) {
        updateNavigationItems(state)

        if state.isLoading && state.bots.isEmpty {
            spinner.startAnimating()
        } else {
            spinner.stopAnimating()
        }

        if let error = state.loadError {
            errorLabel.text = error
            errorLabel.isHidden = false
            retryButton.isHidden = false
        } else {
            errorLabel.isHidden = true
            retryButton.isHidden = true
        }

        emptyLabel.isHidden = state.isLoading || state.loadError != nil || !state.bots.isEmpty

        listStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for bot in state.bots {
            listStack.addArrangedSubview(makeBotCard(bot))
        }

        if let actionError = state.actionError {
            DispatchQueue.main.async { [weak self] in
                guard let self, self.viewModel.state.actionError != nil else { return }
                self.viewModel.consumeActionError()
                guard self.presentedViewController == nil else { return }
                let alert = UIAlertController(title: "操作失败", message: actionError, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "知道了", style: .default))
                self.present(alert, animated: true)
            }
        }
    }

    private func updateNavigationItems(_ state: BotManagementViewModel.State) {
        var rightItems: [UIBarButtonItem] = []
        if state.selectedWorkspaceId != nil {
            let addItem = UIBarButtonItem(
                barButtonSystemItem: .add,
                target: self,
                action: #selector(openCreateSheet)
            )
            addItem.accessibilityLabel = "新建 Bot"
            rightItems.append(addItem)
        }
        if state.workspaces.count > 1 {
            let current = state.workspaces.first { $0.id == state.selectedWorkspaceId }
            let wsTitle = current.map { $0.name.isEmpty ? ($0.isPersonalSpace ? "个人空间" : "工作区") : $0.name } ?? "工作区"
            let actions = state.workspaces.map { ws in
                let label = ws.name.isEmpty ? (ws.isPersonalSpace ? "个人空间" : "工作区") : ws.name
                return UIAction(title: label, state: ws.id == state.selectedWorkspaceId ? .on : .off) { [weak self] _ in
                    Task { await self?.viewModel.selectWorkspace(ws.id) }
                }
            }
            let wsItem = UIBarButtonItem(title: wsTitle, menu: UIMenu(children: actions))
            rightItems.append(wsItem)
        }
        navigationItem.rightBarButtonItems = rightItems
    }

    private func makeBotCard(_ bot: AgentProfileDto) -> UIView {
        let card = UIView()
        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = 14
        card.layer.cornerCurve = .continuous
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.cgColor

        let tint = RuntimeIdentity.resolve(id: bot.backend).tint
        let avatar = UIView()
        avatar.backgroundColor = tint.withAlphaComponent(0.14)
        avatar.layer.cornerRadius = 12
        avatar.layer.borderWidth = 1
        avatar.layer.borderColor = tint.withAlphaComponent(0.28).cgColor
        avatar.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            avatar.widthAnchor.constraint(equalToConstant: 40),
            avatar.heightAnchor.constraint(equalToConstant: 40),
        ])

        let initial = String(bot.name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1))
        let letter = UILabel()
        letter.text = initial.isEmpty ? "B" : initial
        letter.font = UIFont.systemFont(ofSize: 16, weight: .semibold)
        letter.textColor = tint
        letter.translatesAutoresizingMaskIntoConstraints = false
        avatar.addSubview(letter)
        NSLayoutConstraint.activate([
            letter.centerXAnchor.constraint(equalTo: avatar.centerXAnchor),
            letter.centerYAnchor.constraint(equalTo: avatar.centerYAnchor),
        ])

        let nameLabel = UILabel()
        nameLabel.text = bot.name
        nameLabel.font = UIFont.systemFont(ofSize: 16, weight: .semibold)
        nameLabel.textColor = Theme.Colors.textPrimary
        nameLabel.numberOfLines = 1

        let summaryText = bot.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        let titleStack = UIStackView(arrangedSubviews: [nameLabel])
        titleStack.axis = .vertical
        titleStack.spacing = 2
        if !summaryText.isEmpty && summaryText != bot.name {
            let summaryLabel = UILabel()
            summaryLabel.text = summaryText
            summaryLabel.font = Typography.caption
            summaryLabel.textColor = Theme.Colors.textSecondary
            summaryLabel.numberOfLines = 2
            titleStack.addArrangedSubview(summaryLabel)
        }

        let editButton = UIButton(type: .system)
        editButton.setImage(UIImage(systemName: "pencil"), for: .normal)
        editButton.tintColor = Theme.Colors.textSecondary
        editButton.addAction(UIAction { [weak self] _ in
            self?.openEditSheet(botId: bot.id)
        }, for: .touchUpInside)

        var topRowViews: [UIView] = [avatar, titleStack, editButton]
        editButton.widthAnchor.constraint(equalToConstant: 32).isActive = true
        if bot.isSpaceManager {
            let toggleButton = UIButton(type: .system)
            toggleButton.setTitle(bot.enabled ? "停用" : "启用", for: .normal)
            toggleButton.titleLabel?.font = Typography.caption
            toggleButton.addAction(UIAction { [weak self] _ in
                Task { await self?.viewModel.toggleBotEnabled(bot) }
            }, for: .touchUpInside)
            topRowViews.append(toggleButton)
        } else {
            let deleteButton = UIButton(type: .system)
            deleteButton.setImage(UIImage(systemName: "trash"), for: .normal)
            deleteButton.tintColor = Theme.Colors.error
            deleteButton.addAction(UIAction { [weak self] _ in
                self?.confirmDelete(botId: bot.id, botName: bot.name)
            }, for: .touchUpInside)
            deleteButton.widthAnchor.constraint(equalToConstant: 32).isActive = true
            topRowViews.append(deleteButton)
        }

        let topRow = UIStackView(arrangedSubviews: topRowViews)
        topRow.axis = .horizontal
        topRow.alignment = .center
        topRow.spacing = 10

        let backendLabel = bot.kind == "peer" ? "远端" : RuntimeIdentity.resolve(id: bot.backend).displayName
        let permLabel = bot.readOnly ? "只读" : "可写"
        let retentionLabel = bot.historyRetentionDays.map { "1:1 保留 \($0) 天" } ?? "1:1 永久保留"
        var pills: [String] = []
        if bot.isSpaceManager { pills.append("内置管家") }
        pills.append(contentsOf: [backendLabel, permLabel, retentionLabel])
        if !bot.enabled { pills.append("已停用") }

        let pillStack = UIStackView(arrangedSubviews: pills.map(makePill) + [UIView()])
        pillStack.axis = .horizontal
        pillStack.spacing = 6
        pillStack.alignment = .center

        let cardStack = UIStackView(arrangedSubviews: [topRow, pillStack])
        cardStack.axis = .vertical
        cardStack.spacing = 10
        cardStack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(cardStack)

        NSLayoutConstraint.activate([
            cardStack.topAnchor.constraint(equalTo: card.topAnchor, constant: 14),
            cardStack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -14),
            cardStack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 14),
            cardStack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -10),
        ])

        return card
    }

    private func makePill(_ text: String) -> UIView {
        let container = UIView()
        container.backgroundColor = Theme.Colors.surface2
        container.layer.cornerRadius = 9
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textSecondary
        label.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: container.topAnchor, constant: 3),
            label.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -3),
            label.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 8),
            label.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -8),
        ])
        return container
    }

    @objc private func openCreateSheet() {
        viewModel.clearFormError()
        presentEditor(existing: nil)
    }

    private func openEditSheet(botId: String) {
        viewModel.clearFormError()
        Task {
            guard let detail = await viewModel.detail(botId: botId) else { return }
            presentEditor(existing: detail)
        }
    }

    private func presentEditor(existing: AgentProfileDetailDto?) {
        let editor = BotEditorViewController(viewModel: viewModel, existing: existing)
        editor.onRequestDelete = { [weak self] botId, botName in
            self?.dismiss(animated: true) {
                self?.confirmDelete(botId: botId, botName: botName)
            }
        }
        let nav = UINavigationController(rootViewController: editor)
        nav.modalPresentationStyle = .pageSheet
        if let sheet = nav.sheetPresentationController {
            sheet.detents = [.large()]
            sheet.prefersGrabberVisible = true
        }
        present(nav, animated: true)
    }

    private func confirmDelete(botId: String, botName: String) {
        let alert = UIAlertController(
            title: "删除 Bot「\(botName)」？",
            message: "删除后将不可恢复地清除该 Bot 的 1:1 聊天记录（含消息、附件及电脑端 runtime 原生会话记录）；普通群聊里的历史消息会保留。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "删除", style: .destructive) { [weak self] _ in
            Task { _ = await self?.viewModel.deleteBot(id: botId) }
        })
        present(alert, animated: true)
    }
}

/// 新建 / 编辑 Bot 表单页。
private final class BotEditorViewController: UIViewController {
    var onRequestDelete: ((_ botId: String, _ botName: String) -> Void)?

    private let viewModel: BotManagementViewModel
    private let existing: AgentProfileDetailDto?
    private var cancellables = Set<AnyCancellable>()

    private let scrollView = UIScrollView()
    private let stack = UIStackView()
    private let nameField = UITextField()
    private let summaryField = UITextField()
    private let runtimeControl = UISegmentedControl()
    private let permissionControl = UISegmentedControl(items: ["只读（不改代码）", "可写（允许修改）"])
    private let instructionsView = UITextView()
    private let retentionControl = UISegmentedControl(items: ["永久", "3天", "7天", "30天", "90天", "自定义"])
    private let customDaysField = UITextField()
    private let errorLabel = UILabel()
    private var runtimeIds: [String] = []

    private static let defaultRetentionDays = 7
    private static let retentionPresets: [Int?] = [nil, 3, 7, 30, 90]

    init(viewModel: BotManagementViewModel, existing: AgentProfileDetailDto?) {
        self.viewModel = viewModel
        self.existing = existing
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = existing == nil ? "新建 Bot" : "编辑 Bot"
        view.backgroundColor = Theme.Colors.background
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "取消",
            style: .plain,
            target: self,
            action: #selector(cancel)
        )
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: "保存",
            style: .done,
            target: self,
            action: #selector(save)
        )
        configureLayout()
        bind()
    }

    private func configureLayout() {
        scrollView.alwaysBounceVertical = true
        scrollView.keyboardDismissMode = .interactive
        scrollView.translatesAutoresizingMaskIntoConstraints = false

        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(scrollView)
        scrollView.addSubview(stack)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            stack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.md),
            stack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -Spacing.xl),
            stack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.lg),
            stack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.lg),
            stack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -Spacing.lg * 2),
        ])

        let isPeer = existing?.kind == "peer"
        let isSpaceManager = existing?.isSpaceManager == true

        addSectionLabel("名称")
        styleField(nameField, placeholder: "例如：审阅")
        nameField.text = existing?.name
        stack.addArrangedSubview(nameField)

        addSectionLabel("职责简介")
        styleField(summaryField, placeholder: "一句话说明它擅长什么")
        summaryField.text = existing?.summary
        stack.addArrangedSubview(summaryField)

        if !isPeer {
            if isSpaceManager {
                let runtimeHint = UILabel()
                runtimeHint.text = "空间管家固定基于 Builtin 内置运行时运行（可在对话中自由切换 Builtin 模型），不支持删除或跨机共享。"
                runtimeHint.font = Typography.caption
                runtimeHint.textColor = Theme.Colors.textSecondary
                runtimeHint.numberOfLines = 0
                stack.addArrangedSubview(runtimeHint)
            } else {
                addSectionLabel("Runtime")
                var pairs = viewModel.state.runtimes.map { ($0.id, $0.name.isEmpty ? RuntimeIdentity.resolve(id: $0.id).displayName : $0.name) }
                if !pairs.contains(where: { $0.0 == "builtin" }) {
                    pairs.insert(("builtin", "Builtin"), at: 0)
                }
                if let backend = existing?.backend, !backend.isEmpty, !pairs.contains(where: { $0.0 == backend }) {
                    pairs.append((backend, RuntimeIdentity.resolve(id: backend).displayName))
                }
                runtimeIds = pairs.map(\.0)
                runtimeControl.removeAllSegments()
                for (index, pair) in pairs.enumerated() {
                    runtimeControl.insertSegment(withTitle: pair.1, at: index, animated: false)
                }
                let selectedBackend: String
                if let existing {
                    selectedBackend = existing.kind == "builtin" ? "builtin" : existing.backend
                } else {
                    selectedBackend = runtimeIds.first ?? "builtin"
                }
                runtimeControl.selectedSegmentIndex = max(0, runtimeIds.firstIndex(of: selectedBackend) ?? 0)
                stack.addArrangedSubview(runtimeControl)
            }

            addSectionLabel(isSpaceManager ? "管理权限" : "代码权限")
            if isSpaceManager {
                permissionControl.setTitle("只读（仅查阅）", forSegmentAt: 0)
                permissionControl.setTitle("可写（管理与调度）", forSegmentAt: 1)
            }
            permissionControl.selectedSegmentIndex = (existing?.readOnly ?? true) ? 0 : 1
            stack.addArrangedSubview(permissionControl)

            addSectionLabel("系统提示词（可选）")
            instructionsView.font = Typography.body
            instructionsView.textColor = Theme.Colors.textPrimary
            instructionsView.backgroundColor = Theme.Colors.surface
            instructionsView.layer.cornerRadius = 10
            instructionsView.layer.borderWidth = 1
            instructionsView.layer.borderColor = Theme.Colors.border.cgColor
            instructionsView.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
            instructionsView.text = existing?.instructions ?? ""
            instructionsView.heightAnchor.constraint(equalToConstant: 110).isActive = true
            stack.addArrangedSubview(instructionsView)
        }

        addSectionLabel("1:1 聊天记录保留")
        retentionControl.apportionsSegmentWidthsByContent = true
        let initialRetention: Int? = existing == nil ? Self.defaultRetentionDays : existing?.historyRetentionDays
        if let presetIdx = Self.retentionPresets.firstIndex(where: { $0 == initialRetention }) {
            retentionControl.selectedSegmentIndex = presetIdx
            customDaysField.isHidden = true
            customDaysField.text = "14"
        } else {
            retentionControl.selectedSegmentIndex = Self.retentionPresets.count
            customDaysField.isHidden = false
            customDaysField.text = initialRetention.map(String.init) ?? "14"
        }
        retentionControl.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.customDaysField.isHidden = self.retentionControl.selectedSegmentIndex != Self.retentionPresets.count
        }, for: .valueChanged)
        stack.addArrangedSubview(retentionControl)

        styleField(customDaysField, placeholder: "输入 1–365 之间的整数")
        customDaysField.keyboardType = .numberPad
        stack.addArrangedSubview(customDaysField)

        let retentionHint = UILabel()
        retentionHint.text = "超期后后台自动清理该 Bot 1:1 对话的历史展示记录与过期附件；不影响当前模型上下文。"
        retentionHint.font = Typography.caption
        retentionHint.textColor = Theme.Colors.textSecondary
        retentionHint.numberOfLines = 0
        stack.addArrangedSubview(retentionHint)

        errorLabel.font = Typography.caption
        errorLabel.textColor = Theme.Colors.error
        errorLabel.numberOfLines = 0
        errorLabel.isHidden = true
        stack.addArrangedSubview(errorLabel)

        if let existing, !existing.isSpaceManager {
            let deleteButton = UIButton(type: .system)
            deleteButton.setTitle("删除 Bot", for: .normal)
            deleteButton.setTitleColor(Theme.Colors.error, for: .normal)
            deleteButton.addAction(UIAction { [weak self] _ in
                self?.onRequestDelete?(existing.id, existing.name)
            }, for: .touchUpInside)
            stack.addArrangedSubview(deleteButton)
        }
    }

    private func addSectionLabel(_ text: String) {
        let label = UILabel()
        label.text = text
        label.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        label.textColor = Theme.Colors.textSecondary
        stack.addArrangedSubview(label)
    }

    private func styleField(_ field: UITextField, placeholder: String) {
        field.placeholder = placeholder
        field.font = Typography.body
        field.textColor = Theme.Colors.textPrimary
        field.backgroundColor = Theme.Colors.surface
        field.layer.cornerRadius = 10
        field.layer.borderWidth = 1
        field.layer.borderColor = Theme.Colors.border.cgColor
        field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        field.leftViewMode = .always
        field.heightAnchor.constraint(equalToConstant: 42).isActive = true
    }

    private func bind() {
        viewModel.$state
            .sink { [weak self] state in
                guard let self else { return }
                self.errorLabel.text = state.formError
                self.errorLabel.isHidden = state.formError == nil || state.formError?.isEmpty == true
                self.navigationItem.rightBarButtonItem?.isEnabled = !state.saving
            }
            .store(in: &cancellables)
    }

    @objc private func cancel() {
        viewModel.clearFormError()
        dismiss(animated: true)
    }

    @objc private func save() {
        let selectedRetention: Int?
        let idx = retentionControl.selectedSegmentIndex
        if idx < Self.retentionPresets.count {
            selectedRetention = Self.retentionPresets[idx]
        } else {
            let trimmed = (customDaysField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard let days = Int(trimmed), (1...365).contains(days) else {
                errorLabel.text = "保留天数请输入 1 到 365 之间的整数"
                errorLabel.isHidden = false
                return
            }
            selectedRetention = days
        }

        let name = nameField.text ?? ""
        let summary = summaryField.text ?? ""
        let runtimeId = runtimeIds.indices.contains(runtimeControl.selectedSegmentIndex)
            ? runtimeIds[runtimeControl.selectedSegmentIndex]
            : "builtin"
        let readOnly = permissionControl.selectedSegmentIndex == 0
        let instructions = instructionsView.text ?? ""

        Task {
            let ok: Bool
            if let existing {
                ok = await viewModel.updateBot(
                    existing: existing,
                    name: name,
                    summary: summary,
                    runtimeId: runtimeId,
                    instructions: instructions,
                    readOnly: readOnly,
                    historyRetentionDays: selectedRetention
                )
            } else {
                ok = await viewModel.createBot(
                    name: name,
                    summary: summary,
                    runtimeId: runtimeId,
                    instructions: instructions,
                    readOnly: readOnly,
                    historyRetentionDays: selectedRetention
                )
            }
            if ok {
                dismiss(animated: true)
            }
        }
    }
}
