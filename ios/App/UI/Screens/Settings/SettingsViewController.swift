import Combine
import PabootProtocol
import UIKit
import UserNotifications

/// Settings tab: 4 grouped cards (连接 / 工作区与能力 / 偏好 / 关于).
final class SettingsViewController: UIViewController {
    private let viewModel: SettingsViewModel
    private var cancellables = Set<AnyCancellable>()

    init(viewModel: SettingsViewModel? = nil) {
        self.viewModel = viewModel ?? SettingsViewModel()
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()

    /// Hidden address: no host or port leaks until the eye is tapped.
    private static let hiddenAddress = "••••••••"

    // Connection
    private let nameEditButton = UIButton(type: .system)
    private let addressToggleButton = UIButton(type: .system)
    private lazy var nameRow = SettingsKeyValueRow(title: "名称", accessory: nameEditButton)
    private lazy var addressRow = SettingsKeyValueRow(title: "服务器地址", monospaced: true, accessory: addressToggleButton)
    private let tokenRow = SettingsKeyValueRow(title: "Token")
    private let reconnectButton = UIButton(type: .system)
    private var showAddress = false

    // Daemon load status
    private let statusBanner = UIView()
    private let statusSpinner = UIActivityIndicatorView(style: .medium)
    private let statusLabel = UILabel()
    private let retryButton = UIButton(type: .system)

    // Workspace & capabilities navigation rows
    private let workspaceNavRow = SettingsNavRow(
        symbol: "folder",
        title: "工作区",
        subtitle: "主目录与附加目录",
        trailingValue: "未选择"
    )
    private let botsNavRow = SettingsNavRow(
        symbol: "sparkles",
        title: "Bots",
        subtitle: "1:1 对话、权限与保留天数"
    )
    private let providersNavRow = SettingsNavRow(
        symbol: "cpu",
        title: "模型与语音",
        subtitle: "Provider 与 DeepSeek 语音识别 Key"
    )
    private let mcpSkillsNavRow = SettingsNavRow(
        symbol: "puzzlepiece.extension",
        title: "MCP & 技能",
        subtitle: "自定义工具与技能"
    )

    // Preferences
    private let permissionNavRow = SettingsNavRow(
        symbol: "lock.shield",
        title: "新会话默认权限",
        subtitle: "新建会话时的默认工具审批策略",
        trailingValue: "Auto"
    )
    private let replyStyleNavRow = SettingsNavRow(
        symbol: "text.bubble",
        title: "回复风格",
        subtitle: "约束 agent 的表达风格，不影响执行",
        trailingValue: "简洁"
    )
    private let notificationSwitch = UISwitch()
    private let notificationDetail = UILabel()
    private let notificationSettingsRow = SettingsNavRow(
        symbol: "bell.badge",
        title: "打开系统通知设置",
        subtitle: "系统通知权限已关闭，前往开启"
    )
    private let preferenceErrorLabel = UILabel()

    // About
    private let appVersionRow = SettingsKeyValueRow(title: "App 版本")
    private let daemonVersionRow = SettingsKeyValueRow(title: "daemon 版本")

    private static let replyStyleOptions: [(mode: String, title: String, detail: String)] = [
        ("brief", "简洁", "省措辞、不省信息，先结论后要点（推荐）"),
        ("detailed", "详细", "讲全讲细，不刻意压缩"),
        ("custom", "自定义", "用自己的风格提示词"),
        ("off", "关闭", "不注入，用 agent 原生风格"),
    ]

    private var hasLoaded = false

    override func viewDidLoad() {
        super.viewDidLoad()

        title = "设置"
        view.backgroundColor = Theme.Colors.background

        configureScrollView()
        configureSections()
        bind()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)

        Task { await RunNotifications.shared.refreshAuthorization() }
        Task { await viewModel.load(showLoading: !hasLoaded) }
        hasLoaded = true
    }

    private func configureScrollView() {
        scrollView.alwaysBounceVertical = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false

        contentStack.axis = .vertical
        contentStack.spacing = 18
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
    }

    private func configureSections() {
        configureConnectionCard()
        configureStatusBanner()
        configureWorkspaceAndCapabilitiesCard()
        configurePreferencesCard()
        configureAboutCard()
    }

    private func configureConnectionCard() {
        configureSymbolButton(nameEditButton, symbol: "pencil", label: "修改名称") { [weak self] in
            self?.presentRenameConnection()
        }
        configureSymbolButton(addressToggleButton, symbol: "eye", label: "显示地址") { [weak self] in
            guard let self else { return }
            self.showAddress.toggle()
            self.renderConnection()
        }

        var reconnectConfig = UIButton.Configuration.plain()
        reconnectConfig.title = "重新连接"
        reconnectConfig.baseForegroundColor = Theme.Colors.primary
        reconnectConfig.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        reconnectButton.configuration = reconnectConfig
        reconnectButton.addAction(
            UIAction { _ in AppRouter.shared.showConnect() },
            for: .touchUpInside
        )

        let card = SettingsGroupCard(rows: [nameRow, addressRow, tokenRow, reconnectButton])
        contentStack.addArrangedSubview(makeGroup(title: "连接", card: card))
    }

    private func configureStatusBanner() {
        statusBanner.backgroundColor = Theme.Colors.surface
        statusBanner.layer.cornerRadius = 12
        statusBanner.layer.borderWidth = 1
        statusBanner.layer.borderColor = Theme.Colors.border.cgColor
        statusBanner.isHidden = true

        statusSpinner.color = Theme.Colors.textSecondary
        statusSpinner.hidesWhenStopped = true

        statusLabel.font = Typography.caption
        statusLabel.textColor = Theme.Colors.textSecondary
        statusLabel.numberOfLines = 0

        retryButton.setTitle("重试", for: .normal)
        retryButton.setTitleColor(Theme.Colors.primary, for: .normal)
        retryButton.setContentHuggingPriority(.required, for: .horizontal)
        retryButton.isHidden = true
        retryButton.addAction(
            UIAction { [weak self] _ in
                Task { await self?.viewModel.load(showLoading: true) }
            },
            for: .touchUpInside
        )

        let row = UIStackView(arrangedSubviews: [statusSpinner, statusLabel, retryButton])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = Spacing.sm
        row.translatesAutoresizingMaskIntoConstraints = false
        statusBanner.addSubview(row)

        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: statusBanner.topAnchor, constant: 10),
            row.bottomAnchor.constraint(equalTo: statusBanner.bottomAnchor, constant: -10),
            row.leadingAnchor.constraint(equalTo: statusBanner.leadingAnchor, constant: 14),
            row.trailingAnchor.constraint(equalTo: statusBanner.trailingAnchor, constant: -14),
        ])
        contentStack.addArrangedSubview(statusBanner)
    }

    private func configureWorkspaceAndCapabilitiesCard() {
        workspaceNavRow.onTap = { [weak self] in
            self?.navigationController?.pushViewController(WorkspaceManagementViewController(), animated: true)
        }
        botsNavRow.onTap = { [weak self] in
            guard let self else { return }
            self.navigationController?.pushViewController(
                BotManagementViewController(workspaceId: self.viewModel.state.selectedWorkspaceId),
                animated: true
            )
        }
        providersNavRow.onTap = { [weak self] in
            self?.navigationController?.pushViewController(ProviderManagementViewController(), animated: true)
        }
        mcpSkillsNavRow.onTap = { [weak self] in
            guard let self else { return }
            self.navigationController?.pushViewController(
                McpSkillViewController(workspaceId: self.viewModel.state.selectedWorkspaceId),
                animated: true
            )
        }

        let card = SettingsGroupCard(rows: [workspaceNavRow, botsNavRow, providersNavRow, mcpSkillsNavRow])
        contentStack.addArrangedSubview(makeGroup(title: "工作区与能力", card: card))
    }

    private func configurePreferencesCard() {
        permissionNavRow.onTap = { [weak self] in
            self?.presentPermissionModePicker()
        }
        replyStyleNavRow.onTap = { [weak self] in
            self?.presentReplyStylePicker()
        }

        notificationSwitch.onTintColor = Theme.Colors.primary
        notificationSwitch.accessibilityLabel = "使用期间任务提醒"
        notificationSwitch.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            let enabled = self.notificationSwitch.isOn
            Task { await RunNotifications.shared.setEnabled(enabled) }
        }, for: .valueChanged)

        notificationDetail.font = Typography.caption
        notificationDetail.textColor = Theme.Colors.textSecondary
        notificationDetail.numberOfLines = 0
        notificationDetail.text = "离开当前会话后，提醒任务完成或需要审批。"

        let notificationRow = makeNotificationSwitchRow()
        notificationSettingsRow.isHidden = true
        notificationSettingsRow.onTap = {
            if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                UIApplication.shared.open(url)
            }
        }

        let card = SettingsGroupCard(rows: [
            permissionNavRow,
            replyStyleNavRow,
            notificationRow,
            notificationSettingsRow,
        ])

        preferenceErrorLabel.font = Typography.caption
        preferenceErrorLabel.textColor = Theme.Colors.error
        preferenceErrorLabel.numberOfLines = 0
        preferenceErrorLabel.isHidden = true

        let group = makeGroup(title: "偏好", card: card)
        group.addArrangedSubview(preferenceErrorLabel)
        contentStack.addArrangedSubview(group)

        RunNotifications.shared.$state.sink { [weak self] state in
            guard let self else { return }
            self.notificationSwitch.isOn = state.enabled
            self.notificationSwitch.isEnabled = !state.requesting
            self.notificationSettingsRow.isHidden = state.authorization != .denied
            if let error = state.error {
                self.notificationDetail.text = error
            } else if state.authorization == .denied {
                self.notificationDetail.text = "通知权限已关闭，请在系统设置中允许通知。"
            } else {
                self.notificationDetail.text = "离开当前会话后，提醒任务完成或需要审批（仅使用期间生效）。"
            }
        }.store(in: &cancellables)
    }

    private func makeNotificationSwitchRow() -> UIView {
        let container = UIView()
        let iconView = SettingsRowIcon(symbol: "bell")
        let titleLabel = UILabel()
        titleLabel.text = "使用期间任务提醒"
        titleLabel.font = Typography.body
        titleLabel.textColor = Theme.Colors.textPrimary

        let textStack = UIStackView(arrangedSubviews: [titleLabel, notificationDetail])
        textStack.axis = .vertical
        textStack.spacing = 2

        let row = UIStackView(arrangedSubviews: [iconView, textStack, notificationSwitch])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 12
        row.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(row)

        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: container.topAnchor, constant: 11),
            row.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -11),
            row.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 14),
            row.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -14),
        ])
        return container
    }

    private func configureAboutCard() {
        let card = SettingsGroupCard(rows: [appVersionRow, daemonVersionRow])
        contentStack.addArrangedSubview(makeGroup(title: "关于", card: card))
    }

    private func makeGroup(title: String, card: UIView) -> UIStackView {
        let header = UILabel()
        header.text = title
        header.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        header.textColor = Theme.Colors.textSecondary

        let headerWrap = UIView()
        header.translatesAutoresizingMaskIntoConstraints = false
        headerWrap.addSubview(header)
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: headerWrap.topAnchor),
            header.bottomAnchor.constraint(equalTo: headerWrap.bottomAnchor),
            header.leadingAnchor.constraint(equalTo: headerWrap.leadingAnchor, constant: 4),
            header.trailingAnchor.constraint(equalTo: headerWrap.trailingAnchor),
        ])

        let group = UIStackView(arrangedSubviews: [headerWrap, card])
        group.axis = .vertical
        group.spacing = 8
        return group
    }

    // MARK: - Pickers & Modals

    private func presentPermissionModePicker() {
        let state = viewModel.state
        let options = PermissionModeOptions.options(runtime: nil, bypassAllowed: state.bypassAllowed)
        let sheet = UIAlertController(
            title: "新会话默认权限",
            message: "控制新建会话时工具执行的默认审批策略",
            preferredStyle: .actionSheet
        )
        for option in options {
            let prefix = option.mode == state.defaultPermissionMode ? "✓ " : ""
            sheet.addAction(UIAlertAction(title: "\(prefix)\(option.title)", style: .default) { [weak self] _ in
                Task { await self?.viewModel.setDefaultPermissionMode(option.mode) }
            })
        }
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = permissionNavRow
            popover.sourceRect = permissionNavRow.bounds
        }
        present(sheet, animated: true)
    }

    private func presentReplyStylePicker() {
        let state = viewModel.state
        let sheet = UIAlertController(
            title: "回复风格",
            message: "对所有 runtime 与会话生效，仅约束表达方式",
            preferredStyle: .actionSheet
        )
        for option in Self.replyStyleOptions {
            let prefix = option.mode == state.replyStyleMode ? "✓ " : ""
            let suffix = (option.mode == "custom" && !state.replyStyleCustom.isEmpty) ? "（点击编辑）" : ""
            sheet.addAction(UIAlertAction(title: "\(prefix)\(option.title)\(suffix)", style: .default) { [weak self] _ in
                guard let self else { return }
                if option.mode == "custom" {
                    self.presentReplyStyleEditor()
                } else {
                    Task { await self.viewModel.setReplyStyleMode(option.mode) }
                }
            })
        }
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = replyStyleNavRow
            popover.sourceRect = replyStyleNavRow.bounds
        }
        present(sheet, animated: true)
    }

    private func presentReplyStyleEditor() {
        let editor = ReplyStyleEditorViewController()
        editor.initialText = viewModel.state.replyStyleCustom
        editor.onSave = { [weak self] text in
            Task { await self?.viewModel.saveReplyStyleCustom(text) }
        }
        let nav = UINavigationController(rootViewController: editor)
        nav.modalPresentationStyle = .pageSheet
        if let sheet = nav.sheetPresentationController {
            sheet.detents = [.medium(), .large()]
            sheet.prefersGrabberVisible = true
        }
        present(nav, animated: true)
    }

    private func configureSymbolButton(
        _ button: UIButton,
        symbol: String,
        label: String,
        action: @escaping () -> Void
    ) {
        button.setImage(symbolImage(symbol), for: .normal)
        button.tintColor = Theme.Colors.textSecondary
        button.accessibilityLabel = label
        button.translatesAutoresizingMaskIntoConstraints = false
        button.widthAnchor.constraint(equalToConstant: 28).isActive = true
        button.heightAnchor.constraint(equalToConstant: 28).isActive = true
        button.setContentHuggingPriority(.required, for: .horizontal)
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
    }

    private func symbolImage(_ name: String) -> UIImage? {
        UIImage(
            systemName: name,
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .regular)
        )
    }

    private func presentRenameConnection() {
        guard let connection = DaemonSession.shared.connection else { return }
        let alert = UIAlertController(title: "重命名连接", message: nil, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = connection.name
            field.placeholder = "未命名"
            field.clearButtonMode = .whileEditing
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "保存", style: .default) { [weak self] _ in
            let name = alert.textFields?.first?.text ?? ""
            guard let updated = ConnectionStore.shared.rename(connection, name: name) else { return }
            DaemonSession.shared.updateMetadata(updated)
            self?.renderConnection()
        })
        present(alert, animated: true)
    }

    // MARK: - Binding & Rendering

    private func bind() {
        viewModel.$state
            .sink { [weak self] state in
                self?.render(state)
            }
            .store(in: &cancellables)
    }

    private func renderConnection() {
        let connection = DaemonSession.shared.connection
        if let connection {
            let name = connection.name.trimmingCharacters(in: .whitespacesAndNewlines)
            nameRow.setValue(name.isEmpty ? "未命名" : name)
            addressRow.setValue(showAddress ? connection.baseUrl : Self.hiddenAddress)
            tokenRow.setValue("••••••••")
        } else {
            nameRow.setValue("未配置")
            addressRow.setValue("未配置")
            tokenRow.setValue("未配置")
        }
        nameEditButton.isHidden = connection == nil
        addressToggleButton.isHidden = connection == nil
        addressToggleButton.setImage(symbolImage(showAddress ? "eye.slash" : "eye"), for: .normal)
        addressToggleButton.accessibilityLabel = showAddress ? "隐藏地址" : "显示地址"
    }

    private func render(_ state: SettingsViewModel.State) {
        renderConnection()

        let selectedWorkspace = state.workspaces.first(where: { $0.id == state.selectedWorkspaceId })
        let workspaceName: String
        if let ws = selectedWorkspace {
            if ws.family == "life" {
                workspaceName = ws.displayName.isEmpty ? "个人空间" : ws.displayName
            } else {
                workspaceName = ws.name.isEmpty ? URL(fileURLWithPath: ws.path).lastPathComponent : ws.name
            }
        } else {
            workspaceName = "未选择"
        }
        workspaceNavRow.setTrailingValue(workspaceName)
        workspaceNavRow.setEnabled(!state.workspaces.isEmpty)

        let permLabel = PermissionModeOptions.label(for: state.defaultPermissionMode)
        permissionNavRow.setTrailingValue(permLabel)

        let replyLabel = Self.replyStyleOptions.first { $0.mode == state.replyStyleMode }?.title ?? state.replyStyleMode
        replyStyleNavRow.setTrailingValue(replyLabel)

        let prefError = [state.permissionModeError, state.replyStyleError]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
        preferenceErrorLabel.text = prefError
        preferenceErrorLabel.isHidden = prefError.isEmpty

        appVersionRow.setValue(Self.appVersion)
        daemonVersionRow.setValue(state.daemonVersion ?? "未知")

        if state.isLoading && state.workspaces.isEmpty {
            statusBanner.isHidden = false
            statusSpinner.startAnimating()
            statusLabel.text = "正在加载配置…"
            retryButton.isHidden = true
        } else if let error = state.loadError {
            statusBanner.isHidden = false
            statusSpinner.stopAnimating()
            statusLabel.text = error
            retryButton.isHidden = false
        } else {
            statusBanner.isHidden = true
            statusSpinner.stopAnimating()
            retryButton.isHidden = true
        }
    }

    private static var appVersion: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String

        switch (version, build) {
        case let (version?, build?) where !version.isEmpty && !build.isEmpty:
            return "\(version) (\(build))"
        case let (version?, _):
            return version
        default:
            return "未知"
        }
    }
}

// MARK: - Grouped Card Primitives

private final class SettingsGroupCard: UIView {
    private let stack = UIStackView()

    init(rows: [UIView]) {
        super.init(frame: .zero)
        backgroundColor = Theme.Colors.surface
        layer.cornerRadius = 14
        layer.cornerCurve = .continuous
        layer.borderWidth = 1
        layer.borderColor = Theme.Colors.border.cgColor
        clipsToBounds = true

        stack.axis = .vertical
        stack.spacing = 0
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor),
        ])

        for (index, row) in rows.enumerated() {
            if index > 0 {
                let divider = SettingsRowDivider(watching: row)
                stack.addArrangedSubview(divider)
            }
            stack.addArrangedSubview(row)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

/// Hairline divider that mirrors the hidden state of the row directly below it.
private final class SettingsRowDivider: UIView {
    private var observation: NSKeyValueObservation?

    init(watching row: UIView) {
        super.init(frame: .zero)
        backgroundColor = Theme.Colors.border.withAlphaComponent(0.7)
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true
        isHidden = row.isHidden
        observation = row.observe(\.isHidden, options: [.new]) { [weak self] _, change in
            self?.isHidden = change.newValue ?? false
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

private final class SettingsRowIcon: UIView {
    init(symbol: String) {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        backgroundColor = Theme.Colors.primary.withAlphaComponent(0.11)
        layer.cornerRadius = 8
        layer.cornerCurve = .continuous

        let imageView = UIImageView(
            image: UIImage(
                systemName: symbol,
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .medium)
            )
        )
        imageView.tintColor = Theme.Colors.primary
        imageView.contentMode = .scaleAspectFit
        imageView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(imageView)

        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: 30),
            heightAnchor.constraint(equalToConstant: 30),
            imageView.centerXAnchor.constraint(equalTo: centerXAnchor),
            imageView.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

private final class SettingsKeyValueRow: UIView {
    private let valueLabel = UILabel()

    init(title: String, monospaced: Bool = false, accessory: UIView? = nil) {
        super.init(frame: .zero)

        let titleLabel = UILabel()
        titleLabel.text = title
        titleLabel.font = Typography.body
        titleLabel.textColor = Theme.Colors.textSecondary
        titleLabel.setContentHuggingPriority(.required, for: .horizontal)
        titleLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        valueLabel.font = monospaced ? Typography.code : Typography.body
        valueLabel.textColor = Theme.Colors.textPrimary
        valueLabel.textAlignment = .right
        valueLabel.lineBreakMode = .byTruncatingMiddle
        valueLabel.numberOfLines = 1

        let stack = UIStackView(arrangedSubviews: [titleLabel, valueLabel])
        if let accessory {
            stack.addArrangedSubview(accessory)
        }
        stack.axis = .horizontal
        stack.alignment = .center
        stack.spacing = Spacing.sm
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 12),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -12),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setValue(_ value: String) {
        valueLabel.text = value
        valueLabel.accessibilityLabel = value
    }
}

private final class SettingsNavRow: UIControl {
    var onTap: (() -> Void)?

    private let trailingValueLabel = UILabel()

    init(symbol: String, title: String, subtitle: String? = nil, trailingValue: String? = nil) {
        super.init(frame: .zero)

        let icon = SettingsRowIcon(symbol: symbol)
        icon.isUserInteractionEnabled = false

        let titleLabel = UILabel()
        titleLabel.text = title
        titleLabel.font = Typography.body
        titleLabel.textColor = Theme.Colors.textPrimary

        let textStack = UIStackView(arrangedSubviews: [titleLabel])
        textStack.axis = .vertical
        textStack.spacing = 2
        textStack.isUserInteractionEnabled = false

        if let subtitle, !subtitle.isEmpty {
            let subLabel = UILabel()
            subLabel.text = subtitle
            subLabel.font = Typography.caption
            subLabel.textColor = Theme.Colors.textSecondary
            subLabel.numberOfLines = 1
            textStack.addArrangedSubview(subLabel)
        }

        trailingValueLabel.text = trailingValue
        trailingValueLabel.font = Typography.caption
        trailingValueLabel.textColor = Theme.Colors.textSecondary
        trailingValueLabel.textAlignment = .right
        trailingValueLabel.lineBreakMode = .byTruncatingMiddle
        trailingValueLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        trailingValueLabel.setContentHuggingPriority(.required, for: .horizontal)
        trailingValueLabel.isHidden = trailingValue == nil
        trailingValueLabel.isUserInteractionEnabled = false

        let chevron = UIImageView(
            image: UIImage(
                systemName: "chevron.right",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .semibold)
            )
        )
        chevron.tintColor = Theme.Colors.textMuted
        chevron.setContentHuggingPriority(.required, for: .horizontal)
        chevron.isUserInteractionEnabled = false

        let row = UIStackView(arrangedSubviews: [icon, textStack, trailingValueLabel, chevron])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 12
        row.isUserInteractionEnabled = false
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)

        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: topAnchor, constant: 11),
            row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -11),
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
        ])

        addAction(UIAction { [weak self] _ in self?.onTap?() }, for: .touchUpInside)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var isHighlighted: Bool {
        didSet {
            backgroundColor = isHighlighted ? Theme.Colors.surface2 : .clear
        }
    }

    func setTrailingValue(_ value: String?) {
        trailingValueLabel.text = value
        trailingValueLabel.isHidden = value == nil || value?.isEmpty == true
    }

    func setEnabled(_ enabled: Bool) {
        isEnabled = enabled
        alpha = enabled ? 1 : 0.45
    }
}

/// Multiline editor for the platform-wide custom reply style. Defined here so
/// the settings screen needs no new source file (and no project.pbxproj edit).
private final class ReplyStyleEditorViewController: UIViewController, UITextViewDelegate {
    var initialText = ""
    var onSave: ((String) -> Void)?

    private let textView = UITextView()
    private let hint = UILabel()
    private let countLabel = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "自定义回复风格"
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

        textView.text = initialText
        textView.font = Typography.body
        textView.textColor = Theme.Colors.textPrimary
        textView.backgroundColor = Theme.Colors.surface
        textView.layer.cornerRadius = 8
        textView.layer.borderWidth = 1
        textView.layer.borderColor = Theme.Colors.border.cgColor
        textView.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
        textView.delegate = self
        textView.translatesAutoresizingMaskIntoConstraints = false

        hint.text = "先说结论再给要点，用大白话，少用术语。最多 2000 字；保存后对所有 runtime 与 agent 生效。"
        hint.font = Typography.caption
        hint.textColor = Theme.Colors.textSecondary
        hint.numberOfLines = 0
        hint.translatesAutoresizingMaskIntoConstraints = false

        countLabel.font = Typography.caption
        countLabel.textColor = Theme.Colors.textSecondary
        countLabel.textAlignment = .right
        countLabel.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(textView)
        view.addSubview(countLabel)
        view.addSubview(hint)

        NSLayoutConstraint.activate([
            textView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: Spacing.md),
            textView.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.lg),
            textView.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.lg),
            textView.heightAnchor.constraint(greaterThanOrEqualToConstant: 160),

            countLabel.topAnchor.constraint(equalTo: textView.bottomAnchor, constant: 6),
            countLabel.trailingAnchor.constraint(equalTo: textView.trailingAnchor),

            hint.topAnchor.constraint(equalTo: countLabel.bottomAnchor, constant: Spacing.sm),
            hint.leadingAnchor.constraint(equalTo: textView.leadingAnchor),
            hint.trailingAnchor.constraint(equalTo: textView.trailingAnchor),
            hint.bottomAnchor.constraint(
                lessThanOrEqualTo: view.safeAreaLayoutGuide.bottomAnchor,
                constant: -Spacing.lg
            ),
        ])

        updateState()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        textView.becomeFirstResponder()
    }

    func textViewDidChange(_ textView: UITextView) {
        if textView.text.count > 2000 {
            textView.text = String(textView.text.prefix(2000))
        }
        updateState()
    }

    private func updateState() {
        countLabel.text = "\(textView.text.count)/2000"
        let trimmed = textView.text.trimmingCharacters(in: .whitespacesAndNewlines)
        navigationItem.rightBarButtonItem?.isEnabled = !trimmed.isEmpty
    }

    @objc private func cancel() {
        dismiss(animated: true)
    }

    @objc private func save() {
        onSave?(textView.text)
        dismiss(animated: true)
    }
}
