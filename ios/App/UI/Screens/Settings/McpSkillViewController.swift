import Combine
import PabootProtocol
import UIKit
import UniformTypeIdentifiers

/// Settings → MCP & 技能：用户自定义 MCP server + 全局/工作区技能。
final class McpSkillViewController: UIViewController {
    private let workspaceId: String?
    private let viewModel = McpSkillViewModel()
    private var cancellables = Set<AnyCancellable>()

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let tabControl = UISegmentedControl(items: ["MCP servers", "技能"])
    private let scopeControl = UISegmentedControl(items: ["全局", "当前工作区"])

    private var tabIndex = 0
    /// Avoid re-presenting the overwrite alert on every state publish.
    private var conflictAlertShown = false

    init(workspaceId: String? = nil) {
        self.workspaceId = workspaceId
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "MCP & 技能"
        view.backgroundColor = Theme.Colors.background
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: "+ 新增",
            style: .plain,
            target: self,
            action: #selector(addTapped)
        )
        configureLayout()
        bind()
        Task { await viewModel.load(workspaceId: workspaceId) }
    }

    private func configureLayout() {
        scrollView.alwaysBounceVertical = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        contentStack.axis = .vertical
        contentStack.spacing = Spacing.sm
        contentStack.translatesAutoresizingMaskIntoConstraints = false

        tabControl.selectedSegmentIndex = 0
        tabControl.addTarget(self, action: #selector(tabChanged), for: .valueChanged)
        scopeControl.selectedSegmentIndex = 0
        scopeControl.addTarget(self, action: #selector(scopeChanged), for: .valueChanged)

        view.addSubview(scrollView)
        scrollView.addSubview(contentStack)
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            contentStack.topAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.topAnchor,
                constant: Spacing.md
            ),
            contentStack.bottomAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.bottomAnchor,
                constant: -Spacing.lg
            ),
            contentStack.leadingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.leadingAnchor,
                constant: Spacing.md
            ),
            contentStack.trailingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.trailingAnchor,
                constant: -Spacing.md
            ),
            contentStack.widthAnchor.constraint(
                equalTo: scrollView.frameLayoutGuide.widthAnchor,
                constant: -Spacing.md * 2
            ),
        ])
    }

    private func bind() {
        viewModel.$state
            .receive(on: RunLoop.main)
            .sink { [weak self] state in self?.render(state) }
            .store(in: &cancellables)
    }

    private func render(_ state: McpSkillViewModel.State) {
        contentStack.arrangedSubviews.forEach { view in
            contentStack.removeArrangedSubview(view)
            view.removeFromSuperview()
        }

        tabControl.selectedSegmentIndex = tabIndex
        contentStack.addArrangedSubview(tabControl)

        if let error = state.error {
            contentStack.addArrangedSubview(messageLabel(error, color: Theme.Colors.error))
        }
        if let notice = state.notice {
            contentStack.addArrangedSubview(messageLabel(notice, color: Theme.Colors.primary))
        }

        if state.isLoading {
            let spinner = UIActivityIndicatorView(style: .medium)
            spinner.startAnimating()
            contentStack.addArrangedSubview(spinner)
            return
        }

        if tabIndex == 0 {
            let hint = UILabel()
            hint.text = "对所有 runtime 自动生效。Codex 只支持远程 HTTP，旧式 SSE 在 Codex 上会被跳过。"
            hint.font = Typography.caption
            hint.textColor = Theme.Colors.textSecondary
            hint.numberOfLines = 0
            contentStack.addArrangedSubview(hint)
            if state.mcpServers.isEmpty {
                contentStack.addArrangedSubview(emptyLabel("还没有自定义 MCP server。"))
            } else {
                for server in state.mcpServers {
                    contentStack.addArrangedSubview(
                        makeMcpCard(server, testResult: state.testResults[server.id], busy: state.busy)
                    )
                }
            }
        } else {
            scopeControl.selectedSegmentIndex = state.scope == "workspace" ? 1 : 0
            scopeControl.setEnabled(state.workspaceId?.isEmpty == false, forSegmentAt: 1)
            contentStack.addArrangedSubview(scopeControl)

            let hint = UILabel()
            hint.text = "工作区技能优先于同名全局技能。卡片上的 runtime 按钮控制同步到哪些；再点一下即取消同步（只删链接，不删技能本身）。"
            hint.font = Typography.caption
            hint.textColor = Theme.Colors.textSecondary
            hint.numberOfLines = 0
            contentStack.addArrangedSubview(hint)

            let importButton = makeActionButton("导入 zip") { [weak self] in
                self?.presentZipPicker()
            }
            contentStack.addArrangedSubview(importButton)

            if state.skills.isEmpty {
                contentStack.addArrangedSubview(emptyLabel("这个作用域还没有技能。"))
            } else {
                for skill in state.skills {
                    contentStack.addArrangedSubview(makeSkillCard(skill, busy: state.busy))
                }
            }

            contentStack.addArrangedSubview(makeSectionTitle("其他工具装的技能"))
            let runtimeHint = UILabel()
            runtimeHint.text =
                "扫描 Claude Code / Codex / DSH / Antigravity 自己的技能目录（跟随上方作用域），只显示不是 paboot 管的。"
            runtimeHint.font = Typography.caption
            runtimeHint.textColor = Theme.Colors.textSecondary
            runtimeHint.numberOfLines = 0
            contentStack.addArrangedSubview(runtimeHint)

            let wildSkills = state.runtimeSkills.filter { !$0.managedByPaboot }
            if wildSkills.isEmpty {
                contentStack.addArrangedSubview(emptyLabel("这个作用域下没有其他工具安装的技能。"))
            } else {
                for entry in wildSkills {
                    contentStack.addArrangedSubview(makeRuntimeSkillCard(entry, busy: state.busy))
                }
            }
        }

        if let conflict = state.importConflict {
            if !conflictAlertShown {
                conflictAlertShown = true
                presentImportConflict(conflict)
            }
        } else {
            conflictAlertShown = false
        }
    }

    private func makeSectionTitle(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.cardTitle
        label.textColor = Theme.Colors.textPrimary
        return label
    }

    private func makeActionButton(_ title: String, action: @escaping () -> Void) -> UIButton {
        var config = UIButton.Configuration.bordered()
        config.title = title
        let button = UIButton(configuration: config)
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return button
    }

    private func makeRuntimeSkillCard(_ entry: RuntimeSkillDto, busy: Bool) -> UIView {
        let card = makeCard()
        let stack = cardStack(in: card)

        let header = UIStackView()
        header.axis = .horizontal
        header.alignment = .center
        let title = UILabel()
        title.text = entry.name
        title.font = Typography.cardTitle
        title.textColor = Theme.Colors.textPrimary
        let runtime = UILabel()
        runtime.text = runtimeLabel(entry.runtime) + (entry.managedByPaboot ? " · paboot 管理" : "")
        runtime.font = Typography.caption
        runtime.textColor = Theme.Colors.textSecondary
        header.addArrangedSubview(title)
        header.addArrangedSubview(UIView())
        header.addArrangedSubview(runtime)
        stack.addArrangedSubview(header)

        let idLabel = UILabel()
        idLabel.text = entry.id
        idLabel.font = Typography.code
        idLabel.textColor = Theme.Colors.textSecondary
        stack.addArrangedSubview(idLabel)

        let description = UILabel()
        description.text = entry.description
        description.font = Typography.body
        description.textColor = Theme.Colors.textPrimary
        description.numberOfLines = 0
        stack.addArrangedSubview(description)

        let pathLabel = UILabel()
        pathLabel.text = entry.path
        pathLabel.font = Typography.code
        pathLabel.textColor = Theme.Colors.textSecondary
        pathLabel.numberOfLines = 2
        stack.addArrangedSubview(pathLabel)

        let delete = actionButton(
            entry.managedByPaboot ? "由 paboot 管理" : "删除",
            destructive: !entry.managedByPaboot
        ) { [weak self] in
            guard !entry.managedByPaboot else { return }
            self?.confirmDeleteRuntime(entry)
        }
        delete.isEnabled = !busy && !entry.managedByPaboot
        stack.addArrangedSubview(delete)
        return card
    }

    private func confirmDeleteRuntime(_ entry: RuntimeSkillDto) {
        let alert = UIAlertController(
            title: "删除运行时技能",
            message:
                "从 \(runtimeLabel(entry.runtime)) 删除「\(entry.name)」？\n\n路径：\(entry.path)\n" +
                "真实目录会被递归删除，且无法恢复；如果是符号链接只删链接本身。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "删除", style: .destructive) { [weak self] _ in
            Task { await self?.viewModel.deleteRuntimeSkill(entry) }
        })
        present(alert, animated: true)
    }

    private func runtimeLabel(_ runtime: String) -> String {
        switch runtime {
        case "claude": return "Claude Code"
        case "codex": return "Codex"
        case "dsh": return "DSH"
        case "antigravity": return "Antigravity"
        default: return runtime
        }
    }

    private func presentZipPicker() {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.zip], asCopy: true)
        picker.delegate = self
        picker.allowsMultipleSelection = false
        present(picker, animated: true)
    }

    private func presentImportConflict(_ conflict: SkillImportConflict) {
        let alert = UIAlertController(
            title: "技能已存在",
            message: "同名技能已存在（\(conflict.id ?? "自动识别")），覆盖它？",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { [weak self] _ in
            self?.viewModel.dismissImportConflict()
        })
        alert.addAction(UIAlertAction(title: "覆盖", style: .destructive) { [weak self] _ in
            guard let self else { return }
            self.viewModel.dismissImportConflict()
            Task {
                await self.viewModel.importSkill(
                    data: conflict.data,
                    id: conflict.id,
                    overwrite: true
                )
            }
        })
        present(alert, animated: true)
    }

    @objc private func tabChanged() {
        tabIndex = tabControl.selectedSegmentIndex
        // 设置页只做导入与管理；技能不再提供新建入口。
        navigationItem.rightBarButtonItem?.isHidden = tabIndex != 0
        render(viewModel.state)
    }

    @objc private func scopeChanged() {
        Task { await viewModel.setScope(scopeControl.selectedSegmentIndex == 1 ? "workspace" : "user") }
    }

    @objc private func addTapped() {
        guard tabIndex == 0 else { return }
        viewModel.clearMessages()
        presentMcpEditor(draft: McpServerDraft())
    }

    private func presentMcpEditor(draft: McpServerDraft) {
        let editor = McpServerEditorViewController(draft: draft)
        editor.onSave = { [weak self] draft in
            guard let self else { return false }
            return await self.viewModel.saveMcp(draft: draft)
        }
        let nav = UINavigationController(rootViewController: editor)
        present(nav, animated: true)
    }

    private func presentSkillEditor(draft: SkillDraft) {
        let editor = SkillEditorViewController(draft: draft)
        editor.onSave = { [weak self] draft in
            guard let self else { return false }
            return await self.viewModel.saveSkill(draft: draft)
        }
        let nav = UINavigationController(rootViewController: editor)
        present(nav, animated: true)
    }

    private func makeMcpCard(
        _ server: McpServerDto,
        testResult: String?,
        busy: Bool
    ) -> UIView {
        let card = makeCard()
        let stack = cardStack(in: card)

        let title = UILabel()
        title.text = server.name
        title.font = Typography.cardTitle
        title.textColor = Theme.Colors.textPrimary

        let transport = UILabel()
        transport.text = transportLabel(server.transport) + (server.enabled ? "" : " · 已停用")
        transport.font = Typography.caption
        transport.textColor = Theme.Colors.textSecondary
        transport.numberOfLines = 0

        let header = UIStackView()
        header.axis = .horizontal
        header.alignment = .center
        header.addArrangedSubview(title)
        header.addArrangedSubview(UIView())
        let toggle = UISwitch()
        toggle.isOn = server.enabled
        toggle.isEnabled = !busy
        toggle.onTintColor = Theme.Colors.primary
        toggle.addAction(UIAction { [weak self] _ in
            Task { await self?.viewModel.toggleMcp(server) }
        }, for: .valueChanged)
        header.addArrangedSubview(toggle)
        stack.addArrangedSubview(header)
        stack.addArrangedSubview(transport)

        let detail = UILabel()
        detail.text = server.transport == "stdio"
            ? ([server.command ?? ""] + server.args).filter { !$0.isEmpty }.joined(separator: " ")
            : (server.url ?? "")
        detail.font = Typography.code
        detail.textColor = Theme.Colors.textSecondary
        detail.numberOfLines = 0
        stack.addArrangedSubview(detail)

        let keys = server.transport == "stdio" ? server.envKeys : server.headerKeys
        if !keys.isEmpty {
            let keysLabel = UILabel()
            keysLabel.text = (server.transport == "stdio" ? "环境变量：" : "请求头：")
                + keys.joined(separator: ", ")
            keysLabel.font = Typography.caption
            keysLabel.textColor = Theme.Colors.textSecondary
            keysLabel.numberOfLines = 0
            stack.addArrangedSubview(keysLabel)
        }

        let actions = UIStackView()
        actions.axis = .horizontal
        actions.spacing = Spacing.sm
        actions.addArrangedSubview(actionButton("编辑") { [weak self] in
            guard let self else { return }
            Task {
                if let detail = await self.viewModel.mcpDetail(id: server.id) {
                    self.presentMcpEditor(draft: McpServerDraft(detail: detail))
                }
            }
        })
        actions.addArrangedSubview(actionButton("测试") { [weak self] in
            Task { await self?.viewModel.testMcp(server) }
        })
        actions.addArrangedSubview(actionButton("删除", destructive: true) { [weak self] in
            self?.confirmDeleteMcp(server)
        })
        stack.addArrangedSubview(actions)

        if let testResult {
            let result = UILabel()
            result.text = testResult
            result.font = Typography.caption
            result.textColor = Theme.Colors.textSecondary
            result.numberOfLines = 0
            stack.addArrangedSubview(result)
        }
        return card
    }

    private func makeSkillCard(_ skill: SkillDto, busy: Bool) -> UIView {
        let card = makeCard()
        let stack = cardStack(in: card)

        let header = UIStackView()
        header.axis = .horizontal
        header.alignment = .center
        let title = UILabel()
        title.text = skill.name
        title.font = Typography.cardTitle
        title.textColor = Theme.Colors.textPrimary
        let scope = UILabel()
        scope.text = skill.scope == "user" ? "全局" : "工作区"
        scope.font = Typography.caption
        scope.textColor = Theme.Colors.textSecondary
        header.addArrangedSubview(title)
        header.addArrangedSubview(UIView())
        header.addArrangedSubview(scope)
        stack.addArrangedSubview(header)

        let idLabel = UILabel()
        idLabel.text = skill.id
        idLabel.font = Typography.code
        idLabel.textColor = Theme.Colors.textSecondary
        stack.addArrangedSubview(idLabel)

        let description = UILabel()
        description.text = skill.description
        description.font = Typography.body
        description.textColor = Theme.Colors.textPrimary
        description.numberOfLines = 0
        stack.addArrangedSubview(description)

        if let when = skill.whenToUse, !when.isEmpty {
            let whenLabel = UILabel()
            whenLabel.text = "适用：\(when)"
            whenLabel.font = Typography.caption
            whenLabel.textColor = Theme.Colors.textSecondary
            whenLabel.numberOfLines = 0
            stack.addArrangedSubview(whenLabel)
        }

        let runtimesScroll = UIScrollView()
        runtimesScroll.showsHorizontalScrollIndicator = false
        let runtimes = UIStackView()
        runtimes.axis = .horizontal
        runtimes.spacing = Spacing.sm
        runtimes.translatesAutoresizingMaskIntoConstraints = false
        for runtime in ["claude", "codex", "dsh", "antigravity"] {
            let on = skill.runtimes.contains(runtime)
            let toggle = actionButton((on ? "✓ " : "") + runtimeLabel(runtime)) { [weak self] in
                Task { await self?.viewModel.toggleSkillRuntime(skill, runtime: runtime) }
            }
            toggle.isEnabled = !busy
            runtimes.addArrangedSubview(toggle)
        }
        runtimesScroll.addSubview(runtimes)
        NSLayoutConstraint.activate([
            runtimes.topAnchor.constraint(equalTo: runtimesScroll.contentLayoutGuide.topAnchor),
            runtimes.bottomAnchor.constraint(equalTo: runtimesScroll.contentLayoutGuide.bottomAnchor),
            runtimes.leadingAnchor.constraint(equalTo: runtimesScroll.contentLayoutGuide.leadingAnchor),
            runtimes.trailingAnchor.constraint(equalTo: runtimesScroll.contentLayoutGuide.trailingAnchor),
            runtimes.heightAnchor.constraint(equalTo: runtimesScroll.frameLayoutGuide.heightAnchor),
        ])
        stack.addArrangedSubview(runtimesScroll)

        let actions = UIStackView()
        actions.axis = .horizontal
        actions.spacing = Spacing.sm
        actions.addArrangedSubview(actionButton("编辑") { [weak self] in
            guard let self else { return }
            Task {
                if let detail = await self.viewModel.skillDetail(id: skill.id) {
                    self.presentSkillEditor(draft: SkillDraft(detail: detail))
                }
            }
        })
        actions.addArrangedSubview(actionButton("删除", destructive: true) { [weak self] in
            self?.confirmDeleteSkill(skill)
        })
        stack.addArrangedSubview(actions)
        return card
    }

    private func confirmDeleteMcp(_ server: McpServerDto) {
        let alert = UIAlertController(
            title: "删除 MCP server",
            message: "删除「\(server.name)」？之后所有 run 都不再注入它。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "删除", style: .destructive) { [weak self] _ in
            Task { await self?.viewModel.deleteMcp(server) }
        })
        present(alert, animated: true)
    }

    private func confirmDeleteSkill(_ skill: SkillDto) {
        let alert = UIAlertController(
            title: "删除技能",
            message: "删除「\(skill.name)」？",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "删除", style: .destructive) { [weak self] _ in
            Task { await self?.viewModel.deleteSkill(skill) }
        })
        present(alert, animated: true)
    }

    // MARK: - Shared bits

    private func makeCard() -> UIView {
        let card = UIView()
        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = Radius.card
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor
        return card
    }

    private func cardStack(in card: UIView) -> UIStackView {
        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: Spacing.sm),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -Spacing.sm),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -Spacing.md),
        ])
        return stack
    }

    private func actionButton(
        _ title: String,
        destructive: Bool = false,
        action: @escaping () -> Void
    ) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.title = title
        config.contentInsets = NSDirectionalEdgeInsets(top: 4, leading: 0, bottom: 4, trailing: Spacing.sm)
        let button = UIButton(configuration: config)
        button.titleLabel?.font = Typography.body
        button.setTitleColor(
            destructive ? Theme.Colors.error : Theme.Colors.primary,
            for: .normal
        )
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return button
    }

    private func messageLabel(_ text: String, color: UIColor) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = color
        label.numberOfLines = 0
        return label
    }

    private func emptyLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.body
        label.textColor = Theme.Colors.textSecondary
        label.textAlignment = .center
        label.numberOfLines = 0
        label.heightAnchor.constraint(greaterThanOrEqualToConstant: 80).isActive = true
        return label
    }

    private func transportLabel(_ value: String) -> String {
        switch value {
        case "http": return "远程 HTTP"
        case "sse": return "远程 SSE"
        default: return "本地 stdio"
        }
    }
}

extension McpSkillViewController: UIDocumentPickerDelegate {
    func documentPicker(
        _ controller: UIDocumentPickerViewController,
        didPickDocumentsAt urls: [URL]
    ) {
        guard let url = urls.first else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }
        guard let data = try? Data(contentsOf: url) else { return }
        let base = url.deletingPathExtension().lastPathComponent
        let id = base
            .replacingOccurrences(of: "[^A-Za-z0-9_-]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        Task {
            await viewModel.importSkill(data: data, id: id.isEmpty ? nil : id)
        }
    }
}

// MARK: - MCP editor

final class McpServerEditorViewController: UIViewController {
    private var draft: McpServerDraft
    var onSave: ((McpServerDraft) async -> Bool)?

    private let scrollView = UIScrollView()
    private let stack = UIStackView()
    private let nameField = UITextField()
    private let transportControl = UISegmentedControl(items: ["stdio", "HTTP", "SSE"])
    private let commandField = UITextField()
    private let argsView = UITextView()
    private let envView = UITextView()
    private let urlField = UITextField()
    private let headersView = UITextView()
    private let enabledSwitch = UISwitch()

    private let stdioStack = UIStackView()
    private let remoteStack = UIStackView()

    init(draft: McpServerDraft) {
        self.draft = draft
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = draft.id == nil ? "新增 MCP server" : "编辑 MCP server"
        view.backgroundColor = Theme.Colors.background
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "取消",
            style: .plain,
            target: self,
            action: #selector(cancelTapped)
        )
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: "保存",
            style: .done,
            target: self,
            action: #selector(saveTapped)
        )

        configureLayout()
        populate()
    }

    private func configureLayout() {
        scrollView.alwaysBounceVertical = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.spacing = Spacing.md
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scrollView)
        scrollView.addSubview(stack)
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.md),
            stack.bottomAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.bottomAnchor,
                constant: -Spacing.lg
            ),
            stack.leadingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.leadingAnchor,
                constant: Spacing.md
            ),
            stack.trailingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.trailingAnchor,
                constant: -Spacing.md
            ),
            stack.widthAnchor.constraint(
                equalTo: scrollView.frameLayoutGuide.widthAnchor,
                constant: -Spacing.md * 2
            ),
        ])

        nameField.placeholder = "github"
        nameField.borderStyle = .roundedRect
        nameField.autocapitalizationType = .none
        nameField.autocorrectionType = .no
        stack.addArrangedSubview(fieldLabel("名称"))
        stack.addArrangedSubview(nameField)
        let nameHint = UILabel()
        nameHint.text = "字母、数字、下划线或短横线；不能以 paboot_ 开头。"
        nameHint.font = Typography.caption
        nameHint.textColor = Theme.Colors.textSecondary
        nameHint.numberOfLines = 0
        stack.addArrangedSubview(nameHint)

        stack.addArrangedSubview(fieldLabel("类型"))
        transportControl.selectedSegmentIndex = 0
        transportControl.addTarget(self, action: #selector(transportChanged), for: .valueChanged)
        stack.addArrangedSubview(transportControl)

        stdioStack.axis = .vertical
        stdioStack.spacing = Spacing.sm
        commandField.placeholder = "npx"
        commandField.borderStyle = .roundedRect
        commandField.autocapitalizationType = .none
        commandField.autocorrectionType = .no
        stdioStack.addArrangedSubview(fieldLabel("命令"))
        stdioStack.addArrangedSubview(commandField)
        stdioStack.addArrangedSubview(fieldLabel("参数（每行一个）"))
        stdioStack.addArrangedSubview(textView(argsView, height: 80))
        stdioStack.addArrangedSubview(fieldLabel("环境变量（KEY=value，每行一条）"))
        stdioStack.addArrangedSubview(textView(envView, height: 100))
        stack.addArrangedSubview(stdioStack)

        remoteStack.axis = .vertical
        remoteStack.spacing = Spacing.sm
        urlField.placeholder = "https://mcp.example.com/mcp"
        urlField.borderStyle = .roundedRect
        urlField.autocapitalizationType = .none
        urlField.autocorrectionType = .no
        urlField.keyboardType = .URL
        remoteStack.addArrangedSubview(fieldLabel("URL"))
        remoteStack.addArrangedSubview(urlField)
        remoteStack.addArrangedSubview(fieldLabel("请求头（KEY=value，每行一条）"))
        remoteStack.addArrangedSubview(textView(headersView, height: 100))
        stack.addArrangedSubview(remoteStack)

        let enabledRow = UIStackView()
        enabledRow.axis = .horizontal
        enabledRow.alignment = .center
        enabledRow.spacing = Spacing.sm
        let enabledLabel = UILabel()
        enabledLabel.text = "启用"
        enabledLabel.font = Typography.body
        enabledLabel.textColor = Theme.Colors.textPrimary
        enabledSwitch.onTintColor = Theme.Colors.primary
        enabledRow.addArrangedSubview(enabledLabel)
        enabledRow.addArrangedSubview(UIView())
        enabledRow.addArrangedSubview(enabledSwitch)
        stack.addArrangedSubview(enabledRow)
    }

    private func populate() {
        nameField.text = draft.name
        switch draft.transport {
        case "http": transportControl.selectedSegmentIndex = 1
        case "sse": transportControl.selectedSegmentIndex = 2
        default: transportControl.selectedSegmentIndex = 0
        }
        commandField.text = draft.command
        argsView.text = draft.args
        envView.text = draft.envText
        urlField.text = draft.url
        headersView.text = draft.headersText
        enabledSwitch.isOn = draft.enabled
        updateTransportVisibility()
    }

    @objc private func transportChanged() {
        updateTransportVisibility()
    }

    private func updateTransportVisibility() {
        let remote = transportControl.selectedSegmentIndex != 0
        stdioStack.isHidden = remote
        remoteStack.isHidden = !remote
    }

    @objc private func cancelTapped() {
        dismiss(animated: true)
    }

    @objc private func saveTapped() {
        let transport: String
        switch transportControl.selectedSegmentIndex {
        case 1: transport = "http"
        case 2: transport = "sse"
        default: transport = "stdio"
        }
        var next = draft
        next.name = nameField.text ?? ""
        next.transport = transport
        next.command = commandField.text ?? ""
        next.args = argsView.text ?? ""
        next.envText = envView.text ?? ""
        next.url = urlField.text ?? ""
        next.headersText = headersView.text ?? ""
        next.enabled = enabledSwitch.isOn
        navigationItem.rightBarButtonItem?.isEnabled = false
        Task { [weak self] in
            guard let self else { return }
            let saved = await self.onSave?(next) ?? false
            if saved {
                self.dismiss(animated: true)
            } else {
                self.navigationItem.rightBarButtonItem?.isEnabled = true
            }
        }
    }

    private func fieldLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textSecondary
        return label
    }

    private func textView(_ view: UITextView, height: CGFloat) -> UITextView {
        view.font = Typography.code
        view.backgroundColor = Theme.Colors.surface
        view.layer.cornerRadius = Radius.card
        view.layer.borderWidth = 1
        view.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor
        view.autocapitalizationType = .none
        view.autocorrectionType = .no
        view.heightAnchor.constraint(greaterThanOrEqualToConstant: height).isActive = true
        return view
    }
}

// MARK: - Skill editor

final class SkillEditorViewController: UIViewController {
    private var draft: SkillDraft
    var onSave: ((SkillDraft) async -> Bool)?

    private let scrollView = UIScrollView()
    private let stack = UIStackView()
    private let idField = UITextField()
    private let nameField = UITextField()
    private let descriptionField = UITextField()
    private let whenField = UITextField()
    private let toolsField = UITextField()
    private let bodyView = UITextView()

    init(draft: SkillDraft) {
        self.draft = draft
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = draft.id.isEmpty ? "新增技能" : "编辑技能"
        view.backgroundColor = Theme.Colors.background
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "取消",
            style: .plain,
            target: self,
            action: #selector(cancelTapped)
        )
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: "保存",
            style: .done,
            target: self,
            action: #selector(saveTapped)
        )
        configureLayout()
        populate()
    }

    private func configureLayout() {
        scrollView.alwaysBounceVertical = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.spacing = Spacing.md
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scrollView)
        scrollView.addSubview(stack)
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.md),
            stack.bottomAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.bottomAnchor,
                constant: -Spacing.lg
            ),
            stack.leadingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.leadingAnchor,
                constant: Spacing.md
            ),
            stack.trailingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.trailingAnchor,
                constant: -Spacing.md
            ),
            stack.widthAnchor.constraint(
                equalTo: scrollView.frameLayoutGuide.widthAnchor,
                constant: -Spacing.md * 2
            ),
        ])

        for (label, field, placeholder) in [
            ("ID", idField, "release-notes"),
            ("名称", nameField, "发布说明"),
            ("描述（必填）", descriptionField, "什么时候该用这个技能"),
            ("适用场景（可选）", whenField, ""),
            ("允许的工具（逗号分隔）", toolsField, "Read, Write"),
        ] {
            field.placeholder = placeholder
            field.borderStyle = .roundedRect
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            stack.addArrangedSubview(fieldLabel(label))
            stack.addArrangedSubview(field)
        }

        bodyView.font = Typography.code
        bodyView.backgroundColor = Theme.Colors.surface
        bodyView.layer.cornerRadius = Radius.card
        bodyView.layer.borderWidth = 1
        bodyView.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor
        bodyView.autocapitalizationType = .none
        bodyView.autocorrectionType = .no
        bodyView.heightAnchor.constraint(greaterThanOrEqualToConstant: 220).isActive = true
        stack.addArrangedSubview(fieldLabel("正文（Markdown，必填）"))
        stack.addArrangedSubview(bodyView)
        if !draft.bundlePaths.isEmpty {
            let filesLabel = UILabel()
            filesLabel.text = "包内文件：" + draft.bundlePaths.joined(separator: "、")
            filesLabel.font = Typography.caption
            filesLabel.textColor = Theme.Colors.textSecondary
            filesLabel.numberOfLines = 0
            stack.addArrangedSubview(filesLabel)
        }
    }

    private func populate() {
        idField.text = draft.id
        idField.isEnabled = draft.id.isEmpty
        nameField.text = draft.name
        descriptionField.text = draft.description
        whenField.text = draft.whenToUse
        toolsField.text = draft.allowedTools
        bodyView.text = draft.body
    }

    @objc private func cancelTapped() {
        dismiss(animated: true)
    }

    @objc private func saveTapped() {
        var next = draft
        next.id = idField.text ?? ""
        next.name = nameField.text ?? ""
        next.description = descriptionField.text ?? ""
        next.whenToUse = whenField.text ?? ""
        next.allowedTools = toolsField.text ?? ""
        next.body = bodyView.text ?? ""
        navigationItem.rightBarButtonItem?.isEnabled = false
        Task { [weak self] in
            guard let self else { return }
            let saved = await self.onSave?(next) ?? false
            if saved {
                self.dismiss(animated: true)
            } else {
                self.navigationItem.rightBarButtonItem?.isEnabled = true
            }
        }
    }

    private func fieldLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textSecondary
        return label
    }
}
