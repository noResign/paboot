import PabootProtocol
import UIKit

extension ChatViewController {
    // MARK: - Permissions

    func updatePermissionAlert(_ permissionState: PermissionQueueController.State) {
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

    func presentError(_ message: String, needsReconnect: Bool) {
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
