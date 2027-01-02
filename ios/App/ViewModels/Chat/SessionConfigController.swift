import Combine
import Foundation
import PabootProtocol

/// Owns session runtime, permission/memory modes, model selection, parameters, and subscription quota.
@MainActor
final class SessionConfigController {
    struct State: Equatable {
        var runtime = ""
        var permissionMode = "auto"
        var memoryMode = "normal"
        /// Daemon-wide policy: when false, the UI must not offer bypass.
        var bypassAllowed = true
        var model: String?
        var modelParameters: [String: String] = [:]
        var models: [ModelOptionDto] = []
        /// 订阅额度；只有订阅套餐登录才有数值，API key 登录不占位。
        var quota: RuntimeQuotaDto?
    }

    @Published private(set) var state: State

    private let repository: any ChatRepositoryProtocol
    private var quotaGeneration = 0

    init(
        runtime: String?,
        permissionMode: String?,
        repository: any ChatRepositoryProtocol
    ) {
        self.repository = repository
        self.state = State(
            runtime: runtime ?? "",
            permissionMode: permissionMode ?? "auto"
        )
    }

    var modelLabel: String {
        let activeOption: ModelOptionDto?
        if let model = state.model, !model.isEmpty {
            activeOption = state.models.first(where: { $0.id == model })
        } else {
            activeOption = state.models.first(where: { $0.isDefault }) ?? state.models.first
        }
        let name = activeOption?.label.isEmpty == false
            ? activeOption!.label
            : (activeOption?.id ?? state.model ?? "模型")
        let distinctProviders = Set(state.models.compactMap(Self.providerLabel(for:)))
        let providerPrefix = (distinctProviders.count >= 2 ? activeOption.flatMap(Self.providerLabel(for:)) : nil)
            .map { "\($0) · " } ?? ""
        if let param = activeOption?.parameters.first {
            let valueId = state.modelParameters[param.id] ?? param.defaultId
            if let valueId, !valueId.isEmpty {
                let valueLabel = param.values.first(where: { $0.id == valueId })?.label ?? valueId
                return "\(providerPrefix)\(name) \(valueLabel)"
            }
        }
        return "\(providerPrefix)\(name)"
    }

    func loadSecurityPolicy() async {
        do {
            let config = try await repository.config()
            state.bypassAllowed = config.bypassAllowed
            if !config.bypassAllowed && state.permissionMode == "bypass" {
                state.permissionMode = "auto"
            }
        } catch {
            // Older daemons may not expose the field; keep the local default.
        }
    }

    func applySession(_ session: SessionDto, loadCatalogue: Bool) {
        if !session.runtime.isEmpty {
            state.runtime = session.runtime
        }
        state.permissionMode = PermissionModeOptions.clamp(
            session.permissionMode,
            bypassAllowed: state.bypassAllowed
        )
        state.memoryMode = session.memoryMode ?? "normal"
        state.model = session.model
        state.modelParameters = session.modelParameters ?? [:]
        if loadCatalogue {
            loadModels()
        }
    }

    func loadModels() {
        let runtime = state.runtime
        guard !runtime.isEmpty else { return }

        Task { [weak self] in
            guard let self else { return }
            do {
                self.state.models = try await self.repository.models(agentId: runtime)
            } catch {
                // A model catalogue is optional; leave the menu empty.
            }
        }
        // 订阅额度是附带的展示：老 daemon 没有这个端点（404），静默当作没有。
        if state.quota?.runtime != runtime { state.quota = nil }
        quotaGeneration += 1
        let gen = quotaGeneration
        Task { [weak self] in
            guard let self else { return }
            let next = try? await self.repository.quota(agentId: runtime)
            guard self.quotaGeneration == gen, self.state.runtime == runtime else { return }
            self.state.quota = next
        }
    }

    func setPermissionMode(_ mode: String, sessionId: String?, onError: @escaping (String) -> Void) {
        let mode = PermissionModeOptions.clamp(mode, bypassAllowed: state.bypassAllowed)
        guard mode != state.permissionMode else { return }
        state.permissionMode = mode
        guard let sessionId else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                try await self.repository.updatePermissionMode(sessionId: sessionId, mode: mode)
            } catch {
                onError((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
            }
        }
    }

    func setMemoryMode(_ mode: String, sessionId: String?, onError: @escaping (String) -> Void) {
        guard ["normal", "no_injection", "off"].contains(mode) else { return }
        guard mode != state.memoryMode else { return }
        state.memoryMode = mode
        guard let sessionId else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                try await self.repository.updateMemoryMode(sessionId: sessionId, mode: mode)
            } catch {
                onError((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
            }
        }
    }

    /// Applied after the permission sheet PATCHes the mode, so the header menu stays in sync
    /// without sending a second request.
    func applyPermissionMode(_ mode: String) {
        state.permissionMode = PermissionModeOptions.clamp(
            mode,
            bypassAllowed: state.bypassAllowed
        )
    }

    func setModel(_ model: String?, sessionId: String?, onError: @escaping (String) -> Void) {
        let previousModel = state.model
        let previousParameters = state.modelParameters
        state.model = model
        // Drop knobs or knob values the newly selected model does not support.
        state.modelParameters = filterCompatibleParameters(for: model, current: state.modelParameters)

        guard let sessionId else { return }
        let parameters = state.modelParameters.isEmpty ? nil : state.modelParameters

        Task { [weak self] in
            guard let self else { return }
            do {
                if let session = try await self.repository.updateModel(
                    sessionId: sessionId,
                    model: model,
                    parameters: parameters
                ) {
                    self.state.model = session.model
                    self.state.modelParameters = session.modelParameters ?? [:]
                }
            } catch {
                self.state.model = previousModel
                self.state.modelParameters = previousParameters
                onError((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
            }
        }
    }

    func setModelParameter(
        _ parameterId: String,
        valueId: String?,
        sessionId: String?,
        onError: @escaping (String) -> Void
    ) {
        let defaultModel = state.models.first(where: { $0.isDefault == true }) ?? state.models.first
        let targetModel = state.model ?? defaultModel?.id
        setModel(targetModel, parameterId: parameterId, valueId: valueId, sessionId: sessionId, onError: onError)
    }

    func setModel(
        _ model: String?,
        parameterId: String,
        valueId: String?,
        sessionId: String?,
        onError: @escaping (String) -> Void
    ) {
        let previousModel = state.model
        let previousParameters = state.modelParameters
        state.model = model
        state.modelParameters = filterCompatibleParameters(for: model, current: state.modelParameters)
        if let valueId {
            state.modelParameters[parameterId] = valueId
        } else {
            state.modelParameters.removeValue(forKey: parameterId)
        }

        guard let sessionId else { return }
        let parameters = state.modelParameters.isEmpty ? nil : state.modelParameters

        Task { [weak self] in
            guard let self else { return }
            do {
                if let session = try await self.repository.updateModel(
                    sessionId: sessionId,
                    model: model,
                    parameters: parameters
                ) {
                    self.state.model = session.model
                    self.state.modelParameters = session.modelParameters ?? [:]
                }
            } catch {
                self.state.model = previousModel
                self.state.modelParameters = previousParameters
                onError((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
            }
        }
    }

    private func filterCompatibleParameters(
        for model: String?,
        current: [String: String]
    ) -> [String: String] {
        guard let supported = state.models.first(where: { $0.id == model })?.parameters else {
            return [:]
        }
        return current.filter { key, value in
            supported.first(where: { $0.id == key })?.values.contains(where: { $0.id == value }) == true
        }
    }

    // MARK: - Formatting helpers

    static func providerLabel(for option: ModelOptionDto) -> String? {
        if let explicit = option.providerLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !explicit.isEmpty {
            return explicit
        }
        guard let colon = option.id.firstIndex(of: ":"), colon > option.id.startIndex else {
            return nil
        }
        return String(option.id[..<colon])
    }

    /// 模型菜单里那行订阅额度（对齐桌面端 `quotaBadge` / Android `runtimeQuotaBadge`）。
    ///
    /// 只有订阅套餐（`billing == "subscription"` 且 `supported`）才给内容：自己填 API key
    /// 的 runtime 按 token 计费、没有滚动窗口，返回 nil，菜单里就不占位。
    static func quotaSummary(for quota: RuntimeQuotaDto?) -> String? {
        guard let quota, quota.billing == "subscription", quota.supported else { return nil }
        let windows = quota.windows.filter {
            $0.utilization.isFinite && (!$0.label.isEmpty || !$0.id.isEmpty)
        }
        guard !windows.isEmpty else { return nil }
        return windows
            .map { "\(windowLabel($0)) 剩 \(remainingPercent($0))%" }
            .joined(separator: " · ")
    }

    /// 额度的细节（套餐名 + 每个窗口的已用/剩余/重置时间），用于辅助说明文案。
    static func quotaDetail(for quota: RuntimeQuotaDto?, now: Date = Date()) -> String? {
        guard let quota, quota.billing == "subscription", quota.supported else { return nil }
        let windows = quota.windows.filter {
            $0.utilization.isFinite && (!$0.label.isEmpty || !$0.id.isEmpty)
        }
        guard !windows.isEmpty else { return nil }
        var lines: [String] = []
        if let plan = quota.planType, !plan.isEmpty { lines.append("套餐 \(plan)") }
        for window in windows {
            var line = "\(windowLabel(window))：已用 \(formatPercent(window.utilization))% · 剩 \(remainingPercent(window))%"
            let reset = resetCountdown(window.resetsAt, now: now)
            if !reset.isEmpty { line += " · \(reset)" }
            lines.append(line)
        }
        return lines.joined(separator: "\n")
    }

    /// 适合放进 `UIAction.subtitle` 的单行精简副标题（避免多行 `\n` 在 UIMenu 里被截断）。
    static func quotaMenuSubtitle(for quota: RuntimeQuotaDto?, now: Date = Date()) -> String? {
        guard let quota, quota.billing == "subscription", quota.supported else { return nil }
        let windows = quota.windows.filter {
            $0.utilization.isFinite && (!$0.label.isEmpty || !$0.id.isEmpty)
        }
        guard !windows.isEmpty else { return nil }
        var parts: [String] = []
        if let plan = quota.planType, !plan.isEmpty { parts.append("套餐 \(plan)") }
        for window in windows {
            let reset = resetCountdown(window.resetsAt, now: now)
            if !reset.isEmpty { parts.append("\(windowLabel(window)) \(reset)") }
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private static func windowLabel(_ window: QuotaWindowDto) -> String {
        if !window.label.isEmpty { return window.label }
        if !window.id.isEmpty { return window.id }
        return "额度"
    }

    private static func remainingPercent(_ window: QuotaWindowDto) -> Int {
        max(0, min(100, Int((100.0 - window.utilization).rounded())))
    }

    private static func formatPercent(_ value: Double) -> String {
        value == value.rounded()
            ? String(Int(value.rounded()))
            : String(format: "%.1f", value)
    }

    /// `2 小时后重置` / `3 天后重置`；runtime 没给重置时间时为空串。
    static func resetCountdown(_ resetsAt: Int64?, now: Date = Date()) -> String {
        guard let resetsAt else { return "" }
        let delta = Double(resetsAt) / 1000.0 - now.timeIntervalSince1970
        if delta <= 0 { return "即将重置" }
        let minutes = Int((delta / 60.0).rounded())
        if minutes < 1 { return "即将重置" }
        if minutes < 60 { return "\(minutes) 分钟后重置" }
        let hours = Int((Double(minutes) / 60.0).rounded())
        if hours < 48 { return "\(hours) 小时后重置" }
        return "\(Int((Double(hours) / 24.0).rounded())) 天后重置"
    }
}
