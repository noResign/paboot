import PabootProtocol
import UIKit

extension ChatViewController {
    // MARK: - Header menu

    func updateMenu() {
        let state = viewModel.state
        let configState = viewModel.config.state
        let agentState = viewModel.roomAgents.state
        let quickPromptState = viewModel.quickPrompts.state

        let isDirectReadOnlyBot = agentState.directAgentId.map { id in
            agentState.sessionAgents.first(where: { $0.id == id })?.readOnly
                ?? agentState.workspaceAgents.first(where: { $0.id == id })?.readOnly
                ?? false
        } ?? false
        let modelIds = configState.models.map(\.id).joined(separator: ",")
        let modelParams = configState.modelParameters
            .map { "\($0.key)=\($0.value)" }
            .sorted()
            .joined(separator: ",")
        let quotaSummary = ChatViewModel.quotaSummary(for: configState.quota) ?? ""
        let quotaSubtitle = ChatViewModel.quotaMenuSubtitle(for: configState.quota) ?? ""
        let signatureParts: [String] = [
            configState.runtime,
            configState.permissionMode,
            configState.memoryMode,
            String(configState.bypassAllowed),
            String(isDirectReadOnlyBot),
            configState.model ?? "",
            state.sessionId ?? "",
            agentState.directAgentId ?? "",
            String(state.streaming),
            String(agentState.deletingSession),
            String(quickPromptState.supported),
            String(agentState.agentsSupported),
            String(agentState.sessionAgents.count),
            modelIds,
            modelParams,
            quotaSummary,
            quotaSubtitle,
        ]
        let signature = signatureParts.joined(separator: "|")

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

    func updateQuickPromptBar() {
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

    func presentQuickPrompts() {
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

    func presentForwardSheet(speakerName: String?, conclusion: String) {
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

}
