import Combine
import PabootProtocol
import UIKit

/// Provider catalog management for builtin runtime + Memory.
final class ProviderManagementViewController: UIViewController {
    private let viewModel = ProviderViewModel()
    private var cancellables = Set<AnyCancellable>()

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "模型 Provider"
        view.backgroundColor = Theme.Colors.background
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: "+ 新增",
            style: .plain,
            target: self,
            action: #selector(addProvider)
        )
        configureLayout()
        bind()
        Task { await viewModel.load() }
        Task { await viewModel.loadRuntimeQuotas(forceRefresh: false) }
    }

    private func configureLayout() {
        scrollView.alwaysBounceVertical = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        contentStack.axis = .vertical
        contentStack.spacing = Spacing.sm
        contentStack.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(scrollView)
        scrollView.addSubview(contentStack)
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.md),
            contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -Spacing.lg),
            contentStack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.md),
            contentStack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.md),
            contentStack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -Spacing.md * 2),
        ])
    }

    private func bind() {
        viewModel.$state
            .receive(on: RunLoop.main)
            .sink { [weak self] state in self?.render(state) }
            .store(in: &cancellables)
    }

    private func render(_ state: ProviderViewModel.State) {
        contentStack.arrangedSubviews.forEach { view in
            contentStack.removeArrangedSubview(view)
            view.removeFromSuperview()
        }

        if let error = state.error {
            contentStack.addArrangedSubview(messageLabel(error, color: Theme.Colors.error))
        }
        if let notice = state.notice {
            contentStack.addArrangedSubview(messageLabel(notice, color: Theme.Colors.primary))
        }

        if state.runtimesLoading || !state.runtimes.isEmpty {
            contentStack.addArrangedSubview(makeRuntimeQuotasCard(state))
        }

        if state.isLoading && state.providers.isEmpty {
            let spinner = UIActivityIndicatorView(style: .medium)
            spinner.startAnimating()
            contentStack.addArrangedSubview(spinner)
        } else if state.providers.isEmpty {
            let empty = UILabel()
            empty.text = "还没有 Provider，点右上角「+ 新增」添加一个。"
            empty.font = Typography.body
            empty.textColor = Theme.Colors.textSecondary
            empty.textAlignment = .center
            empty.numberOfLines = 0
            empty.heightAnchor.constraint(greaterThanOrEqualToConstant: 120).isActive = true
            contentStack.addArrangedSubview(empty)
        } else {
            let ordered = state.providers.filter(\.hasApiKey) + state.providers.filter { !$0.hasApiKey }
            let choices = availableDefaultChoices(ordered)
            if !choices.isEmpty {
                contentStack.addArrangedSubview(
                    makeGlobalModelRolesCard(
                        defaultModel: state.defaultModel,
                        memoryModel: state.memoryModel,
                        choices: choices,
                        busy: state.busy
                    )
                )
            }
            for provider in ordered {
                contentStack.addArrangedSubview(
                    makeProviderCard(
                        provider,
                        defaultModel: state.defaultModel,
                        memoryModel: state.memoryModel,
                        busy: state.busy
                    )
                )
            }
        }

        // 语音识别：唯一不走 daemon 的一项 —— Key 存本机 Keychain，识别请求由
        // 手机直接发往 DeepSeek。放在 provider 列表之后单独说明，且不受 provider
        // 加载失败影响（没有 provider 也能配语音）。
        contentStack.addArrangedSubview(makeSectionTitle("语音识别"))
        contentStack.addArrangedSubview(makeAsrCard())
    }

    /// 小标题：`SettingsSectionTitle` 在设置页里是 private，这里自带一个同等样式。
    private func makeSectionTitle(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.cardTitle
        label.textColor = Theme.Colors.textPrimary
        return label
    }

    private func makeAsrCard() -> UIView {
        let card = UIView()
        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = Radius.card
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor

        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: Spacing.sm),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -Spacing.xs),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -Spacing.md),
        ])

        let configured = AsrKeyStore.isConfigured

        let header = UIStackView()
        header.axis = .horizontal
        header.alignment = .center
        header.spacing = Spacing.xs
        let title = UILabel()
        title.text = "DeepSeek"
        title.font = Typography.cardTitle
        header.addArrangedSubview(title)
        header.addArrangedSubview(UIView())
        let status = UILabel()
        status.text = configured ? "Key 已配置" : "未配置 Key"
        status.font = Typography.caption
        status.textColor = configured ? Theme.Colors.primary : Theme.Colors.textSecondary
        header.addArrangedSubview(status)
        stack.addArrangedSubview(header)

        let hint = UILabel()
        hint.text = "按住说话时的识别服务。Key 只保存在本机，识别请求由手机直接发往 DeepSeek，不经过 daemon。"
        hint.font = Typography.caption
        hint.textColor = Theme.Colors.textSecondary
        hint.numberOfLines = 0
        stack.addArrangedSubview(hint)

        let actions = UIStackView()
        actions.axis = .horizontal
        actions.spacing = Spacing.sm
        let edit = UIButton(type: .system)
        edit.setTitle(configured ? "更换 API Key" : "设置 API Key", for: .normal)
        edit.titleLabel?.font = Typography.body
        edit.addAction(UIAction { [weak self] _ in self?.presentAsrKeyEditor() }, for: .touchUpInside)
        actions.addArrangedSubview(edit)
        if configured {
            let clear = UIButton(type: .system)
            clear.setTitle("清除", for: .normal)
            clear.titleLabel?.font = Typography.body
            clear.tintColor = Theme.Colors.error
            clear.addAction(
                UIAction { [weak self] _ in
                    AsrKeyStore.set(nil)
                    self?.rerender()
                },
                for: .touchUpInside
            )
            actions.addArrangedSubview(clear)
        }
        actions.addArrangedSubview(UIView())
        stack.addArrangedSubview(actions)
        return card
    }

    private func presentAsrKeyEditor() {
        let alert = UIAlertController(
            title: "DeepSeek API Key",
            message: "仅用于语音识别，保存在本机 Keychain。",
            preferredStyle: .alert
        )
        alert.addTextField { field in
            field.placeholder = "sk-…"
            field.isSecureTextEntry = true
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            // 清除按钮与 rightView 抢同一个位置：编辑时清除按钮会盖住眼睛，
            // 而编辑时正是要看明文的时候，所以这里不要清除按钮。
            field.clearButtonMode = .never
            attachRevealButton(to: field, label: "API Key")
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "保存", style: .default) { [weak self, weak alert] _ in
            AsrKeyStore.set(alert?.textFields?.first?.text)
            self?.rerender()
        })
        present(alert, animated: true)
    }

    /// 重画整页：Key 是本机状态，不经过 viewModel。
    private func rerender() {
        render(viewModel.state)
    }

    private struct DefaultModelChoice {
        let qualifiedId: String
        let modelLabel: String
        let providerLabel: String
    }

    private func availableDefaultChoices(_ providers: [ProviderDto]) -> [DefaultModelChoice] {
        var choices: [DefaultModelChoice] = []
        for provider in providers where provider.hasApiKey {
            let providerName = provider.label.isEmpty ? provider.id : provider.label
            for model in provider.models where model.enabled != false {
                let modelName = (model.label?.isEmpty == false ? model.label! : model.id)
                choices.append(
                    DefaultModelChoice(
                        qualifiedId: "\(provider.id):\(model.id)",
                        modelLabel: modelName,
                        providerLabel: providerName
                    )
                )
            }
        }
        return choices
    }

    private func makeRuntimeQuotasCard(_ state: ProviderViewModel.State) -> UIView {
        let card = UIView()
        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = Radius.card
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor

        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: Spacing.sm),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -Spacing.sm),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -Spacing.md),
        ])

        let anyLoading = state.runtimesLoading || state.runtimeQuotas.values.contains(where: \.loading)
        let header = UIStackView()
        header.axis = .horizontal
        header.alignment = .center
        header.spacing = Spacing.xs
        let titleLabel = UILabel()
        titleLabel.text = "已接入 Runtime"
        titleLabel.font = Typography.cardTitle
        titleLabel.textColor = Theme.Colors.textPrimary
        header.addArrangedSubview(titleLabel)
        header.addArrangedSubview(UIView())
        let refreshButton = makeActionButton(anyLoading ? "刷新中…" : "刷新额度", color: Theme.Colors.primary)
        refreshButton.isEnabled = !anyLoading
        refreshButton.addAction(
            UIAction { [weak self] _ in
                Task { await self?.viewModel.refreshRuntimeQuotas() }
            },
            for: .touchUpInside
        )
        header.addArrangedSubview(refreshButton)
        stack.addArrangedSubview(header)

        if state.runtimesLoading && state.runtimes.isEmpty {
            let loadingLabel = UILabel()
            loadingLabel.text = "正在检测本机已接入的 Runtime…"
            loadingLabel.font = Typography.caption
            loadingLabel.textColor = Theme.Colors.textSecondary
            stack.addArrangedSubview(loadingLabel)
            return card
        }

        for (index, agent) in state.runtimes.enumerated() {
            if index > 0 {
                let divider = UIView()
                divider.backgroundColor = Theme.Colors.border
                divider.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true
                stack.addArrangedSubview(divider)
            }
            let identity = RuntimeIdentity.resolve(id: agent.id, fallbackName: agent.name)
            let entry = state.runtimeQuotas[agent.id]
            let quota = entry?.quota
            let windows: [QuotaWindowDto]
            if let quota, quota.billing == "subscription", quota.supported {
                windows = quota.windows.filter {
                    $0.utilization.isFinite && (!$0.label.isEmpty || !$0.id.isEmpty)
                }
            } else {
                windows = []
            }

            let rowStack = UIStackView()
            rowStack.axis = .vertical
            rowStack.spacing = 4

            let nameRow = UIStackView()
            nameRow.axis = .horizontal
            nameRow.alignment = .center
            nameRow.spacing = 7
            let dot = UIView()
            dot.backgroundColor = identity.tint
            dot.layer.cornerRadius = 4
            dot.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                dot.widthAnchor.constraint(equalToConstant: 8),
                dot.heightAnchor.constraint(equalToConstant: 8),
            ])
            let nameLabel = UILabel()
            nameLabel.text = identity.displayName.isEmpty ? agent.name : identity.displayName
            nameLabel.font = Typography.body
            nameLabel.textColor = Theme.Colors.textPrimary
            nameRow.addArrangedSubview(dot)
            nameRow.addArrangedSubview(nameLabel)
            if let planType = quota?.planType, !planType.isEmpty {
                let planLabel = UILabel()
                planLabel.text = " \(planType) "
                planLabel.font = Typography.caption
                planLabel.textColor = Theme.Colors.textSecondary
                planLabel.backgroundColor = Theme.Colors.surface2
                planLabel.layer.cornerRadius = 6
                planLabel.layer.masksToBounds = true
                nameRow.addArrangedSubview(planLabel)
            }
            nameRow.addArrangedSubview(UIView())
            rowStack.addArrangedSubview(nameRow)

            if entry == nil || entry?.loading == true {
                let note = UILabel()
                note.text = "查询中…"
                note.font = Typography.caption
                note.textColor = Theme.Colors.textSecondary
                rowStack.addArrangedSubview(note)
            } else if !windows.isEmpty {
                for window in windows {
                    let line = UIStackView()
                    line.axis = .horizontal
                    line.alignment = .center
                    line.spacing = 8
                    let label = UILabel()
                    label.text = !window.label.isEmpty ? window.label : (!window.id.isEmpty ? window.id : "额度")
                    label.font = Typography.caption
                    label.textColor = Theme.Colors.textSecondary
                    label.setContentHuggingPriority(.defaultLow, for: .horizontal)

                    let left = ProviderViewModel.remainingPercent(window)
                    let leftLabel = UILabel()
                    leftLabel.text = "剩 \(left)%"
                    leftLabel.font = Typography.caption
                    leftLabel.textColor = left == 0
                        ? Theme.Colors.error
                        : (left <= 20 ? Theme.Colors.warning : Theme.Colors.primary)
                    leftLabel.setContentHuggingPriority(.required, for: .horizontal)
                    leftLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

                    line.addArrangedSubview(label)
                    line.addArrangedSubview(leftLabel)

                    let reset = ChatViewModel.resetCountdown(window.resetsAt)
                    if !reset.isEmpty {
                        let resetLabel = UILabel()
                        resetLabel.text = reset
                        resetLabel.font = Typography.caption
                        resetLabel.textColor = Theme.Colors.textSecondary
                        resetLabel.setContentHuggingPriority(.required, for: .horizontal)
                        resetLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
                        line.addArrangedSubview(resetLabel)
                    }
                    rowStack.addArrangedSubview(line)
                }
            } else if let entry {
                let note = UILabel()
                note.text = ProviderViewModel.quotaUnavailableLabel(for: entry)
                note.font = Typography.caption
                note.textColor = Theme.Colors.textSecondary
                rowStack.addArrangedSubview(note)
            }

            stack.addArrangedSubview(rowStack)
        }

        return card
    }

    private func makeGlobalModelRolesCard(
        defaultModel: String?,
        memoryModel: String?,
        choices: [DefaultModelChoice],
        busy: Bool
    ) -> UIView {
        let card = UIView()
        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = Radius.card
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor

        let container = UIStackView()
        container.axis = .vertical
        container.spacing = 0
        container.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(container)
        NSLayoutConstraint.activate([
            container.topAnchor.constraint(equalTo: card.topAnchor),
            container.bottomAnchor.constraint(equalTo: card.bottomAnchor),
            container.leadingAnchor.constraint(equalTo: card.leadingAnchor),
            container.trailingAnchor.constraint(equalTo: card.trailingAnchor),
        ])

        func displayText(for current: String?, emptyLabel: String) -> String {
            guard let current, !current.isEmpty else { return emptyLabel }
            if let match = choices.first(where: { $0.qualifiedId == current }) {
                return "\(match.modelLabel) · \(match.providerLabel)"
            }
            return current
        }

        func makeRoleRow(titleText: String, valueText: String, onTap: @escaping () -> Void) -> UIView {
            let wrapper = UIView()
            let row = UIStackView()
            row.axis = .horizontal
            row.alignment = .center
            row.spacing = Spacing.sm
            row.translatesAutoresizingMaskIntoConstraints = false
            wrapper.addSubview(row)
            NSLayoutConstraint.activate([
                row.topAnchor.constraint(equalTo: wrapper.topAnchor, constant: Spacing.sm),
                row.bottomAnchor.constraint(equalTo: wrapper.bottomAnchor, constant: -Spacing.sm),
                row.leadingAnchor.constraint(equalTo: wrapper.leadingAnchor, constant: Spacing.md),
                row.trailingAnchor.constraint(equalTo: wrapper.trailingAnchor, constant: -Spacing.md),
            ])
            let textStack = UIStackView()
            textStack.axis = .vertical
            textStack.spacing = 2
            let title = UILabel()
            title.text = titleText
            title.font = Typography.cardTitle
            title.textColor = Theme.Colors.textPrimary
            let value = UILabel()
            value.text = valueText
            value.font = Typography.caption
            value.textColor = Theme.Colors.textSecondary
            value.numberOfLines = 1
            textStack.addArrangedSubview(title)
            textStack.addArrangedSubview(value)

            let pick = makeActionButton("选择", color: Theme.Colors.primary)
            pick.isEnabled = !busy
            pick.addAction(UIAction { _ in onTap() }, for: .touchUpInside)

            row.addArrangedSubview(textStack)
            row.addArrangedSubview(pick)
            return wrapper
        }

        container.addArrangedSubview(
            makeRoleRow(
                titleText: "默认模型",
                valueText: displayText(for: defaultModel, emptyLabel: "自动（首个已配置模型）")
            ) { [weak self] in
                self?.presentModelRolePicker(isMemory: false, current: defaultModel, choices: choices)
            }
        )
        let divider = UIView()
        divider.backgroundColor = Theme.Colors.border
        divider.heightAnchor.constraint(equalToConstant: 1).isActive = true
        container.addArrangedSubview(divider)
        container.addArrangedSubview(
            makeRoleRow(
                titleText: "记忆模型",
                valueText: displayText(for: memoryModel, emptyLabel: "关闭（不自动整理）")
            ) { [weak self] in
                self?.presentModelRolePicker(isMemory: true, current: memoryModel, choices: choices)
            }
        )
        return card
    }

    private func presentModelRolePicker(
        isMemory: Bool,
        current: String?,
        choices: [DefaultModelChoice]
    ) {
        let sheet = UIAlertController(
            title: isMemory ? "记忆模型" : "默认模型",
            message: nil,
            preferredStyle: .actionSheet
        )
        let multiProvider = Set(choices.map(\.providerLabel)).count >= 2
        let emptyLabel = isMemory ? "关闭（不自动整理）" : "自动（首个已配置模型）"
        let emptyTitle = (current == nil || current?.isEmpty == true)
            ? "✓ \(emptyLabel)"
            : emptyLabel
        sheet.addAction(UIAlertAction(title: emptyTitle, style: .default) { [weak self] _ in
            Task {
                if isMemory {
                    await self?.viewModel.setMemoryModel(nil)
                } else {
                    await self?.viewModel.setDefaultModel(nil)
                }
            }
        })
        for choice in choices {
            let prefix = current == choice.qualifiedId ? "✓ " : ""
            let suffix = multiProvider ? "（\(choice.providerLabel)）" : ""
            sheet.addAction(UIAlertAction(title: "\(prefix)\(choice.modelLabel)\(suffix)", style: .default) { [weak self] _ in
                Task {
                    if isMemory {
                        await self?.viewModel.setMemoryModel(choice.qualifiedId)
                    } else {
                        await self?.viewModel.setDefaultModel(choice.qualifiedId)
                    }
                }
            })
        }
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        }
        present(sheet, animated: true)
    }

    private func makeProviderCard(
        _ provider: ProviderDto,
        defaultModel: String?,
        memoryModel: String?,
        busy: Bool
    ) -> UIView {
        let card = UIView()
        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = Radius.card
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor

        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: Spacing.sm),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -Spacing.xs),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -Spacing.md),
        ])

        let header = UIStackView()
        header.axis = .horizontal
        header.alignment = .top
        header.spacing = Spacing.sm

        let titleStack = UIStackView()
        titleStack.axis = .vertical
        titleStack.spacing = 1
        let title = UILabel()
        title.text = provider.label.isEmpty ? provider.id : provider.label
        title.font = Typography.cardTitle
        title.textColor = Theme.Colors.textPrimary
        title.numberOfLines = 1
        titleStack.addArrangedSubview(title)
        if showProviderId(provider) {
            let id = UILabel()
            id.text = provider.id
            id.font = Typography.caption
            id.textColor = Theme.Colors.textMuted
            titleStack.addArrangedSubview(id)
        }
        header.addArrangedSubview(titleStack)

        let keyLabel = UILabel()
        keyLabel.text = provider.hasApiKey
            ? "● Key 已配置\(provider.apiKeySource.map { " · \($0)" } ?? "")"
            : "● 未配置 Key"
        keyLabel.font = Typography.caption
        keyLabel.textColor = provider.hasApiKey ? Theme.Colors.success : Theme.Colors.warning
        keyLabel.setContentHuggingPriority(.required, for: .horizontal)
        keyLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        let headerSpacer = UIView()
        header.addArrangedSubview(headerSpacer)
        header.addArrangedSubview(keyLabel)
        stack.addArrangedSubview(header)

        let baseUrl = UILabel()
        baseUrl.text = provider.baseUrl
        baseUrl.font = Typography.code
        baseUrl.textColor = Theme.Colors.textSecondary
        baseUrl.numberOfLines = 1
        baseUrl.lineBreakMode = .byTruncatingMiddle
        stack.addArrangedSubview(baseUrl)

        let enabledModels = provider.models.filter { $0.enabled != false }.count
        let supportsImages = provider.models.contains { $0.supportsImages == true }
        let defaultMatch = provider.models.first { "\(provider.id):\($0.id)" == defaultModel }
        let memoryMatch = provider.models.first { "\(provider.id):\($0.id)" == memoryModel }
        var meta = "\(providerKindLabel(provider.kind))"
        if provider.builtin { meta += " · 内置" }
        meta += " · \(provider.models.count) 个模型 · 已启用 \(enabledModels) 个"
        if supportsImages { meta += " · 支持图片" }
        if let defaultMatch {
            let name = defaultMatch.label?.isEmpty == false ? defaultMatch.label! : defaultMatch.id
            meta += " · 默认 \(name)"
        }
        if let memoryMatch {
            let name = memoryMatch.label?.isEmpty == false ? memoryMatch.label! : memoryMatch.id
            meta += " · 记忆 \(name)"
        }
        let metaLabel = UILabel()
        metaLabel.text = meta
        metaLabel.font = Typography.caption
        metaLabel.textColor = Theme.Colors.textSecondary
        metaLabel.numberOfLines = 0
        stack.addArrangedSubview(metaLabel)

        let divider = UIView()
        divider.backgroundColor = Theme.Colors.border
        divider.heightAnchor.constraint(equalToConstant: 1).isActive = true
        stack.addArrangedSubview(divider)

        let actions = UIStackView()
        actions.axis = .horizontal
        actions.alignment = .center
        actions.spacing = 2
        let edit = makeActionButton(provider.hasApiKey ? "编辑" : "配置 Key", color: Theme.Colors.primary)
        edit.addAction(UIAction { [weak self] _ in
            self?.viewModel.clearMessages()
            self?.presentEditor(provider: provider)
        }, for: .touchUpInside)
        actions.addArrangedSubview(edit)
        if provider.hasApiKey {
            let test = makeActionButton("测试", color: Theme.Colors.textPrimary)
            test.isEnabled = !busy
            test.addAction(UIAction { [weak self] _ in
                Task { await self?.viewModel.test(provider) }
            }, for: .touchUpInside)
            let refresh = makeActionButton("刷新", color: Theme.Colors.textPrimary)
            refresh.isEnabled = !busy
            refresh.addAction(UIAction { [weak self] _ in
                Task { await self?.viewModel.refreshModels(provider) }
            }, for: .touchUpInside)
            actions.addArrangedSubview(test)
            actions.addArrangedSubview(refresh)
        }
        let spacer = UIView()
        actions.addArrangedSubview(spacer)
        if !provider.builtin {
            let delete = makeActionButton("删除", color: Theme.Colors.error)
            delete.isEnabled = !busy
            delete.addAction(UIAction { [weak self] _ in
                self?.confirmDelete(provider)
            }, for: .touchUpInside)
            actions.addArrangedSubview(delete)
        }
        stack.addArrangedSubview(actions)
        return card
    }

    @objc private func addProvider() {
        viewModel.clearMessages()
        presentEditor(provider: nil)
    }

    private func presentEditor(provider: ProviderDto?) {
        let editor = ProviderEditorViewController(provider: provider)
        editor.onSave = { [weak self] draft in
            Task { await self?.viewModel.save(original: provider, draft: draft) }
        }
        let nav = UINavigationController(rootViewController: editor)
        nav.modalPresentationStyle = .pageSheet
        if let sheet = nav.sheetPresentationController {
            sheet.detents = [.large()]
            sheet.prefersGrabberVisible = true
        }
        present(nav, animated: true)
    }

    private func confirmDelete(_ provider: ProviderDto) {
        let alert = UIAlertController(
            title: "删除 Provider",
            message: "删除「\(provider.label.isEmpty ? provider.id : provider.label)」？历史会话保留，但之后使用该模型的 run 会失败。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "删除", style: .destructive) { [weak self] _ in
            Task { await self?.viewModel.delete(provider) }
        })
        present(alert, animated: true)
    }

    private func messageLabel(_ text: String, color: UIColor) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = color
        label.numberOfLines = 0
        return label
    }

    private func makeActionButton(_ title: String, color: UIColor) -> UIButton {
        var configuration = UIButton.Configuration.plain()
        configuration.title = title
        configuration.baseForegroundColor = color
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 5, leading: 8, bottom: 5, trailing: 8)
        let button = UIButton(configuration: configuration)
        button.titleLabel?.font = Typography.caption
        return button
    }
}

private final class ProviderEditorViewController: UIViewController {
    var onSave: ((ProviderDraft) -> Void)?

    private let provider: ProviderDto?
    private let scrollView = UIScrollView()
    private let stack = UIStackView()
    private let kindControl = UISegmentedControl(items: ["OpenAI-compatible", "Anthropic"])
    private let idField = UITextField()
    private let labelField = UITextField()
    private let baseUrlField = UITextField()
    private let apiKeyField = UITextField()
    private let clearKeySwitch = UISwitch()
    private let clearKeyRow = UIStackView()
    private let modelIdsView = UITextView()

    init(provider: ProviderDto?) {
        self.provider = provider
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        if let provider {
            title = "编辑 \(provider.label.isEmpty ? provider.id : provider.label)"
        } else {
            title = "新增 Provider"
        }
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
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.spacing = Spacing.sm
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scrollView)
        scrollView.addSubview(stack)
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.lg),
            stack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -Spacing.lg),
            stack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.lg),
            stack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.lg),
            stack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -Spacing.lg * 2),
        ])

        configureField(idField, placeholder: "my-provider")
        configureField(labelField, placeholder: "我的 Provider")
        configureField(baseUrlField, placeholder: "https://api.example.com")
        configureField(apiKeyField, placeholder: "可选，也可以稍后设置", secure: true)
        idField.autocapitalizationType = .none
        idField.autocorrectionType = .no
        baseUrlField.keyboardType = .URL

        stack.addArrangedSubview(sectionLabel("连接"))
        stack.addArrangedSubview(captionLabel("协议类型"))
        stack.addArrangedSubview(kindControl)
        stack.addArrangedSubview(captionLabel("ID"))
        stack.addArrangedSubview(idField)
        stack.addArrangedSubview(captionLabel("显示名称"))
        stack.addArrangedSubview(labelField)
        stack.addArrangedSubview(captionLabel("Base URL"))
        stack.addArrangedSubview(baseUrlField)
        stack.addArrangedSubview(captionLabel("API Key"))
        stack.addArrangedSubview(apiKeyField)

        clearKeyRow.axis = .horizontal
        clearKeyRow.spacing = Spacing.sm
        clearKeyRow.alignment = .center
        clearKeyRow.addArrangedSubview(clearKeySwitch)
        clearKeyRow.addArrangedSubview(captionLabel("清除已保存的 Key（环境变量 fallback 仍可生效）"))
        stack.addArrangedSubview(clearKeyRow)

        stack.addArrangedSubview(sectionLabel("模型目录"))
        stack.addArrangedSubview(captionLabel("模型 ID（每行一个）"))
        modelIdsView.font = Typography.code
        modelIdsView.textColor = Theme.Colors.textPrimary
        modelIdsView.backgroundColor = Theme.Colors.surface
        modelIdsView.layer.borderWidth = 1
        modelIdsView.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor
        modelIdsView.layer.cornerRadius = Radius.card
        modelIdsView.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
        modelIdsView.heightAnchor.constraint(equalToConstant: 130).isActive = true
        stack.addArrangedSubview(modelIdsView)
        stack.addArrangedSubview(
            captionLabel("已有模型会按 id 保留 Tools / 图片 / 上下文配置；新模型默认支持 Tools、不支持图片。")
        )
    }

    private func populate() {
        guard let provider else {
            kindControl.selectedSegmentIndex = 0
            clearKeyRow.isHidden = true
            return
        }
        idField.text = provider.id
        idField.isEnabled = false
        labelField.text = provider.label
        baseUrlField.text = provider.baseUrl
        kindControl.selectedSegmentIndex = provider.kind == "anthropic" ? 1 : 0
        apiKeyField.placeholder = provider.hasApiKey ? "已配置；留空不修改" : "未配置；输入新 Key"
        modelIdsView.text = provider.models.map(\.id).joined(separator: "\n")
        clearKeyRow.isHidden = !provider.hasApiKey
        clearKeySwitch.isOn = false
    }

    @objc private func saveTapped() {
        let id = (idField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let baseUrl = (baseUrlField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else {
            presentValidation("Provider ID 不能为空")
            return
        }
        guard !baseUrl.isEmpty else {
            presentValidation("Base URL 不能为空")
            return
        }
        let draft = ProviderDraft(
            id: id,
            kind: kindControl.selectedSegmentIndex == 1 ? "anthropic" : "openai",
            label: labelField.text ?? "",
            baseUrl: baseUrl,
            apiKey: apiKeyField.text ?? "",
            clearKey: clearKeySwitch.isOn,
            modelIds: modelIdsView.text
        )
        onSave?(draft)
        dismiss(animated: true)
    }

    @objc private func cancelTapped() {
        dismiss(animated: true)
    }

    private func presentValidation(_ message: String) {
        let alert = UIAlertController(title: "无法保存", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }

    private func configureField(_ field: UITextField, placeholder: String, secure: Bool = false) {
        field.placeholder = placeholder
        field.isSecureTextEntry = secure
        field.font = Typography.body
        field.textColor = Theme.Colors.textPrimary
        field.backgroundColor = Theme.Colors.surface
        field.layer.cornerRadius = Radius.card
        field.layer.borderWidth = 1
        field.layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor
        field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        field.leftViewMode = .always
        field.heightAnchor.constraint(greaterThanOrEqualToConstant: 46).isActive = true
        if secure {
            attachRevealButton(to: field, label: "API Key")
        }
    }

    private func sectionLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.cardTitle
        label.textColor = Theme.Colors.textPrimary
        return label
    }

    private func captionLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textSecondary
        label.numberOfLines = 0
        return label
    }
}

private func providerKindLabel(_ kind: String) -> String {
    kind == "anthropic" ? "Anthropic" : "OpenAI-compatible"
}

private func normalizedProviderLabel(_ value: String) -> String {
    value.replacingOccurrences(of: #"[\s_-]+"#, with: "", options: .regularExpression).lowercased()
}

private func showProviderId(_ provider: ProviderDto) -> Bool {
    normalizedProviderLabel(provider.id)
        != normalizedProviderLabel(provider.label.isEmpty ? provider.id : provider.label)
}

/// 在安全输入框右侧挂一枚眼睛：默认掩码，点一下显示明文，便于核对粘贴的 Key。
/// `UIAlertController` 里的输入框也能用——它就是个普通 `UITextField`，靠 `rightView` 放按钮。
/// 文件级而非某个类的成员：provider 编辑器与语音识别弹窗分属两个 view controller。
private func attachRevealButton(to field: UITextField, label: String) {
    let eye = UIButton(type: .system)
    eye.tintColor = Theme.Colors.textSecondary
    eye.setImage(UIImage(systemName: "eye"), for: .normal)
    eye.frame = CGRect(x: 0, y: 0, width: 30, height: 24)
    eye.accessibilityLabel = "显示\(label)"
    eye.addAction(
        UIAction { [weak field, weak eye] _ in
            guard let field else { return }
            let reveal = field.isSecureTextEntry
            // 切换 secure 会让已输入内容在某些系统版本上被清掉，先存后写回。
            let existing = field.text ?? ""
            field.isSecureTextEntry = !reveal
            field.text = ""
            field.insertText(existing)
            eye?.setImage(
                UIImage(systemName: reveal ? "eye.slash" : "eye"),
                for: .normal
            )
            eye?.accessibilityLabel = "\(reveal ? "隐藏" : "显示")\(label)"
        },
        for: .touchUpInside
    )
    // 包一层：`rightView` 贴着边框，留出与正文相同的边距。
    let container = UIView(frame: CGRect(x: 0, y: 0, width: 38, height: 24))
    container.addSubview(eye)
    field.rightView = container
    field.rightViewMode = .always
}
