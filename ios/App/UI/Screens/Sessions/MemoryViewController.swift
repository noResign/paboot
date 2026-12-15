import UIKit
import PabootProtocol

private struct MemoryGroup {
    let category: String
    let label: String
    let items: [MemoryItemDto]
}

private let memoryGroupSpec: [(category: String, label: String)] = [
    ("identity", "身份背景"),
    ("preference", "习惯偏好"),
    ("relationship", "人物关系"),
    ("context", "近期状态"),
    ("convention", "编码约定"),
    ("architecture", "架构决策"),
    ("gotcha", "踩坑记录"),
    ("workflow", "工作流程"),
]

private func memoryCategoryLabel(_ category: String) -> String {
    memoryGroupSpec.first { $0.category == category }?.label ?? category
}

private func profileModeLabel(_ mode: String) -> String {
    switch mode {
    case "off": return "不继承全局画像"
    case "portable": return "便携画像"
    case "full": return "完整画像"
    default: return "画像 \(mode)"
    }
}

private func shortItemId(_ id: String) -> String {
    String(id.replacingOccurrences(of: "-", with: "").prefix(4))
}

private func memoryAuthorityLabel(_ item: MemoryItemDto) -> String {
    item.authority == "user_confirmed" ? "你已确认" : "自动整理"
}

private func memoryDateLabel(_ timestamp: Int64?) -> String {
    guard let timestamp, timestamp > 0 else { return "—" }
    let formatter = DateFormatter()
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.string(from: Date(timeIntervalSince1970: TimeInterval(timestamp) / 1000))
}

private func memoryMatches(_ item: MemoryItemDto, query: String) -> Bool {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if needle.isEmpty { return true }
    let haystack = [
        item.content,
        item.topicKey,
        item.keywords.joined(separator: "\n"),
        item.evidence.map { $0.quote ?? "" }.joined(separator: "\n"),
    ].joined(separator: "\n").lowercased()
    return haystack.contains(needle)
}

private func groupedMemory(_ items: [MemoryItemDto], query: String) -> [MemoryGroup] {
    memoryGroupSpec.compactMap { spec in
        let rows = items
            .filter { $0.category == spec.category && memoryMatches($0, query: query) }
            .sorted { lhs, rhs in
                let leftConfirmed = lhs.authority == "user_confirmed" ? 1 : 0
                let rightConfirmed = rhs.authority == "user_confirmed" ? 1 : 0
                if leftConfirmed != rightConfirmed { return leftConfirmed > rightConfirmed }
                if lhs.importance != rhs.importance { return lhs.importance > rhs.importance }
                return lhs.updatedAt > rhs.updatedAt
            }
        return rows.isEmpty ? nil : MemoryGroup(category: spec.category, label: spec.label, items: rows)
    }
}

/// Memory v2: L1 Core Profile preview, L3 recent session episodes, grouped L2 items + detail page.
final class MemoryViewController: UIViewController, UITableViewDataSource, UITableViewDelegate, UISearchBarDelegate {
    private let repository = MemoryRepository()
    private let workspaceId: String
    private let workspaceName: String
    private let family: String

    private let statusLabel = UILabel()
    private let searchBar = UISearchBar()
    private let tableView = UITableView(frame: .zero, style: .insetGrouped)
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let emptyLabel = UILabel()

    private var items: [MemoryItemDto] = []
    private var groups: [MemoryGroup] = []
    private var status: MemoryStatusDto?
    private var settings: WorkspaceMemoryDto?
    private var brief: MemoryBriefDto?
    private var briefExpanded = false
    private var episodes: [MemoryEpisodeDto] = []
    private var statusUnavailable = false
    private var query = ""
    private var hasLoaded = false
    private var loadGeneration = 0

    init(workspaceId: String, workspaceName: String, family: String = "life") {
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
        self.family = family
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "记忆"
        view.backgroundColor = Theme.Colors.background
        configureLayout()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        load()
    }

    private func configureLayout() {
        statusLabel.numberOfLines = 0
        statusLabel.font = Typography.caption
        statusLabel.textColor = Theme.Colors.textSecondary
        statusLabel.translatesAutoresizingMaskIntoConstraints = false

        searchBar.placeholder = "搜索内容、关键词或来源原话"
        searchBar.delegate = self
        searchBar.searchBarStyle = .minimal
        searchBar.translatesAutoresizingMaskIntoConstraints = false

        tableView.dataSource = self
        tableView.delegate = self
        tableView.backgroundColor = Theme.Colors.background
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 64
        tableView.translatesAutoresizingMaskIntoConstraints = false

        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.hidesWhenStopped = true

        emptyLabel.translatesAutoresizingMaskIntoConstraints = false
        emptyLabel.numberOfLines = 0
        emptyLabel.textAlignment = .center
        emptyLabel.font = Typography.caption
        emptyLabel.textColor = Theme.Colors.textSecondary
        emptyLabel.isHidden = true

        view.addSubview(statusLabel)
        view.addSubview(searchBar)
        view.addSubview(tableView)
        view.addSubview(spinner)
        view.addSubview(emptyLabel)

        NSLayoutConstraint.activate([
            statusLabel.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: Spacing.xs),
            statusLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.lg),
            statusLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.lg),

            searchBar.topAnchor.constraint(equalTo: statusLabel.bottomAnchor, constant: Spacing.xxs),
            searchBar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.sm),
            searchBar.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.sm),

            tableView.topAnchor.constraint(equalTo: searchBar.bottomAnchor),
            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            tableView.bottomAnchor.constraint(equalTo: view.bottomAnchor),

            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),

            emptyLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: 30),
            emptyLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.lg),
            emptyLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.lg),
        ])
    }

    private func load() {
        loadGeneration += 1
        let generation = loadGeneration
        if !hasLoaded {
            spinner.startAnimating()
        }
        Task {
            if let currentSettings = try? await repository.settings(workspaceId: workspaceId) {
                guard generation == loadGeneration else { return }
                settings = currentSettings
                if !currentSettings.enabled {
                    hasLoaded = true
                    spinner.stopAnimating()
                    items = []
                    brief = nil
                    episodes = []
                    statusUnavailable = true
                    updateStatusLabel()
                    rebuildGroups()
                    return
                }
            }

            do {
                let rows = try await repository.list(workspaceId: workspaceId)
                guard generation == loadGeneration else { return }
                hasLoaded = true
                spinner.stopAnimating()
                items = rows
                rebuildGroups()
            } catch {
                guard generation == loadGeneration else { return }
                spinner.stopAnimating()
                presentError(error)
                return
            }

            do {
                let currentStatus = try await repository.status(workspaceId: workspaceId)
                guard generation == loadGeneration else { return }
                status = currentStatus
                statusUnavailable = false
                updateStatusLabel()
            } catch {
                guard generation == loadGeneration else { return }
                statusUnavailable = true
                updateStatusLabel()
            }

            if let currentSettings = try? await repository.settings(workspaceId: workspaceId) {
                guard generation == loadGeneration else { return }
                settings = currentSettings
                updateStatusLabel()
            }
            if let currentBrief = try? await repository.brief(workspaceId: workspaceId) {
                guard generation == loadGeneration else { return }
                brief = currentBrief
                rebuildGroups()
            }
            if let currentEpisodes = try? await repository.episodes(workspaceId: workspaceId) {
                guard generation == loadGeneration else { return }
                episodes = Array(currentEpisodes.prefix(6))
                rebuildGroups()
            }
        }
    }

    private func updateStatusLabel() {
        let base: String
        if settings?.enabled == false {
            base = "记忆未启用；请在桌面端启用后使用。"
        } else if statusUnavailable {
            base = "记忆状态暂不可用；列表仍可正常浏览。"
        } else {
            let pending = status?.pendingSources ?? 0
            if let model = status?.extractionModel, !model.isEmpty {
                base = status?.modelAvailable == true
                    ? "自动整理（\(model)）· 已记 \(items.count) 条 · \(pending) 条待整理"
                    : "记忆模型配置不可用（\(model)）：请检查 Provider 的 Key、启用状态和模型目录。"
            } else {
                base = "仅记录，未整理：在桌面设置 → 模型 Provider 里勾选「用于记忆」后会自动补齐。"
            }
        }
        statusLabel.text = base + settingsSummary()
    }

    /// Read-only view of the workspace switches; desktop owns the edits.
    private func settingsSummary() -> String {
        guard let settings, settings.enabled else { return "" }
        var parts = ["记忆已启用"]
        parts.append(settings.injectionEnabled ? "注入开" : "只记录")
        if let profile = settings.profileMode {
            parts.append(profileModeLabel(profile))
        }
        if let readable = settings.lifeReadable {
            parts.append(readable ? "个人空间可读" : "个人空间不可读")
        }
        return "\n" + parts.joined(separator: " · ")
    }

    private func rebuildGroups() {
        groups = groupedMemory(items, query: query)
        emptyLabel.isHidden = !groups.isEmpty || showsBrief || showsEpisodes
        emptyLabel.text = query.isEmpty
            ? (family == "life"
                ? "还没有记忆。在「个人空间」里正常聊天即可，消息会在后台归纳。"
                : "还没有记忆。先在桌面端启用这个工作区的记忆，再正常聊天。")
            : "没有匹配的记忆。"
        UIView.performWithoutAnimation { tableView.reloadData() }
    }

    func searchBar(_ searchBar: UISearchBar, textDidChange searchText: String) {
        query = searchText
        rebuildGroups()
    }

    private var showsBrief: Bool {
        guard let brief else { return false }
        return !brief.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var showsEpisodes: Bool { !episodes.isEmpty }

    private var briefSection: Int? {
        showsBrief ? 0 : nil
    }

    private var episodesSection: Int? {
        guard showsEpisodes else { return nil }
        return showsBrief ? 1 : 0
    }

    private var fixedSections: Int {
        (showsBrief ? 1 : 0) + (showsEpisodes ? 1 : 0)
    }

    private func groupIndex(for section: Int) -> Int {
        section - fixedSections
    }

    func numberOfSections(in tableView: UITableView) -> Int {
        groups.count + fixedSections
    }

    func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        if let briefSection, section == briefSection, let brief {
            return "新对话默认带入（\(brief.usedItemIds.count) 条 · \(brief.charCount) 字）"
        }
        if let episodesSection, section == episodesSection {
            return "最近会话足迹（只读）"
        }
        let group = groups[groupIndex(for: section)]
        return "\(group.label)（\(group.items.count)）"
    }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        if let briefSection, section == briefSection { return 1 }
        if let episodesSection, section == episodesSection { return episodes.count }
        return groups[groupIndex(for: section)].items.count
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        if let briefSection, indexPath.section == briefSection, let brief {
            let cell = tableView.dequeueReusableCell(withIdentifier: "memory-brief")
                ?? UITableViewCell(style: .subtitle, reuseIdentifier: "memory-brief")
            if briefExpanded {
                cell.textLabel?.text = brief.markdown.trimmingCharacters(in: .whitespacesAndNewlines)
                cell.textLabel?.numberOfLines = 0
                cell.textLabel?.font = Typography.caption
                cell.detailTextLabel?.text = "点击收起"
            } else {
                cell.textLabel?.text = "每次开启新对话时自动带入的核心记忆摘要"
                cell.textLabel?.numberOfLines = 2
                cell.textLabel?.font = Typography.body
                cell.detailTextLabel?.text = "点击展开查看完整带入内容"
            }
            cell.textLabel?.textColor = Theme.Colors.textPrimary
            cell.detailTextLabel?.font = Typography.caption
            cell.detailTextLabel?.textColor = Theme.Colors.textSecondary
            cell.accessoryType = .none
            cell.backgroundColor = Theme.Colors.surface
            return cell
        }
        if let episodesSection, indexPath.section == episodesSection {
            let episode = episodes[indexPath.row]
            let cell = tableView.dequeueReusableCell(withIdentifier: "memory-episode")
                ?? UITableViewCell(style: .subtitle, reuseIdentifier: "memory-episode")
            cell.textLabel?.text = episode.title.isEmpty ? "会话小结" : episode.title
            cell.textLabel?.numberOfLines = 2
            cell.textLabel?.font = Typography.body
            cell.textLabel?.textColor = Theme.Colors.textPrimary

            let fileCount = Set(episode.filesRead + episode.filesModified).count
            let sessionHint = episode.sessionId.isEmpty
                ? ""
                : " · 会话 \(String(episode.sessionId.replacingOccurrences(of: "-", with: "").prefix(4)))"
            let fileHint = fileCount > 0 ? " · \(fileCount) 个文件" : ""
            var lines: [String] = []
            if !episode.summary.isEmpty && episode.summary != episode.title {
                lines.append(episode.summary)
            }
            if !episode.handoff.isEmpty {
                lines.append("衔接：\(episode.handoff)")
            }
            lines.append("\(memoryDateLabel(episode.updatedAt))\(sessionHint)\(fileHint)")

            cell.detailTextLabel?.text = lines.joined(separator: "\n")
            cell.detailTextLabel?.numberOfLines = 0
            cell.detailTextLabel?.font = Typography.caption
            cell.detailTextLabel?.textColor = Theme.Colors.textSecondary
            cell.accessoryType = .none
            cell.backgroundColor = Theme.Colors.surface
            return cell
        }
        let item = groups[groupIndex(for: indexPath.section)].items[indexPath.row]
        let cell = tableView.dequeueReusableCell(withIdentifier: "memory-row")
            ?? UITableViewCell(style: .subtitle, reuseIdentifier: "memory-row")
        cell.textLabel?.text = item.content
        cell.textLabel?.numberOfLines = 2
        cell.textLabel?.font = Typography.body
        cell.textLabel?.textColor = Theme.Colors.textPrimary
        let privateLabel = item.sensitivity == "private" ? " · 私密" : ""
        let scopeLabel =
            item.scope != "workspace:\(workspaceId)" && !item.scopeLabel.isEmpty
                ? " · \(item.scopeLabel)"
                : ""
        cell.detailTextLabel?.text =
            "\(memoryAuthorityLabel(item))\(scopeLabel)\(privateLabel) · #\(shortItemId(item.id)) · \(memoryDateLabel(item.updatedAt))"
        cell.detailTextLabel?.font = Typography.caption
        cell.detailTextLabel?.textColor = Theme.Colors.textSecondary
        cell.accessoryType = .disclosureIndicator
        cell.backgroundColor = Theme.Colors.surface
        return cell
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        if let briefSection, indexPath.section == briefSection {
            briefExpanded.toggle()
            tableView.reloadSections(IndexSet(integer: briefSection), with: .automatic)
            return
        }
        if indexPath.section < fixedSections { return }
        let item = groups[groupIndex(for: indexPath.section)].items[indexPath.row]
        let detail = MemoryDetailViewController(
            item: item,
            repository: repository,
            workspaceId: workspaceId,
            workspaceName: workspaceName,
            // 关闭记忆后仍可查看与忘记；编辑这类写入由服务端拒绝，这里同步置灰。
            writesEnabled: settings?.enabled != false
        ) { [weak self] in
            self?.load()
        }
        navigationController?.pushViewController(detail, animated: true)
    }

    private func presentError(_ error: Error) {
        let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        let alert = UIAlertController(title: "操作失败", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }
}

/// Detail page: full content, topicKey/keywords, metrics, source quotes, and edit/forget actions.
private final class MemoryDetailViewController: UIViewController {
    private let repository: MemoryRepository
    private let workspaceId: String
    private let workspaceName: String
    /// False when the workspace's memory switch is off: the daemon refuses writes.
    private let writesEnabled: Bool
    private var item: MemoryItemDto
    private let onChanged: () -> Void

    private let scrollView = UIScrollView()
    private let stack = UIStackView()

    init(
        item: MemoryItemDto,
        repository: MemoryRepository,
        workspaceId: String,
        workspaceName: String,
        writesEnabled: Bool,
        onChanged: @escaping () -> Void
    ) {
        self.item = item
        self.repository = repository
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
        self.writesEnabled = writesEnabled
        self.onChanged = onChanged
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "记忆详情"
        view.backgroundColor = Theme.Colors.background
        configureLayout()
        render()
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
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),

            stack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.md),
            stack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -Spacing.xl),
            stack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.lg),
            stack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.lg),
            stack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -Spacing.lg * 2),
        ])
    }

    private func render() {
        stack.arrangedSubviews.forEach {
            stack.removeArrangedSubview($0)
            $0.removeFromSuperview()
        }

        let badge = UILabel()
        let privateLabel = item.sensitivity == "private" ? " · 私密" : ""
        let scopeLabel = !item.scopeLabel.isEmpty ? " · \(item.scopeLabel)" : ""
        badge.text =
            "\(memoryCategoryLabel(item.category)) · \(memoryAuthorityLabel(item))\(scopeLabel)\(privateLabel) · #mem_\(shortItemId(item.id))"
        badge.font = Typography.caption
        badge.textColor = Theme.Colors.textSecondary
        badge.numberOfLines = 0
        stack.addArrangedSubview(badge)

        let contentLabel = UILabel()
        contentLabel.text = item.content
        contentLabel.font = Typography.pageTitle
        contentLabel.textColor = Theme.Colors.textPrimary
        contentLabel.numberOfLines = 0
        stack.addArrangedSubview(contentLabel)

        if !item.topicKey.isEmpty || !item.keywords.isEmpty {
            var detailLines: [String] = []
            if !item.topicKey.isEmpty {
                detailLines.append("主题：\(item.topicKey)")
            }
            if !item.keywords.isEmpty {
                detailLines.append("关键词：\(item.keywords.joined(separator: " · "))")
            }
            let topicLabel = UILabel()
            topicLabel.text = detailLines.joined(separator: "\n")
            topicLabel.font = Typography.caption
            topicLabel.textColor = Theme.Colors.textSecondary
            topicLabel.numberOfLines = 0
            stack.addArrangedSubview(topicLabel)
        }

        let meta = UILabel()
        meta.text =
            "置信度 \(Int((item.confidence * 100).rounded()))% · 重要度 \(Int((item.importance * 100).rounded()))% · 召回命中 \(item.hitCount) 次 · 更新 \(memoryDateLabel(item.updatedAt))"
        meta.font = Typography.caption
        meta.textColor = Theme.Colors.textMuted
        meta.numberOfLines = 0
        stack.addArrangedSubview(meta)

        let sourceTitle = UILabel()
        sourceTitle.text = "来源原话"
        sourceTitle.font = Typography.caption
        sourceTitle.textColor = Theme.Colors.textSecondary
        stack.addArrangedSubview(sourceTitle)

        if item.evidence.isEmpty {
            let empty = UILabel()
            empty.text = "这条记忆没有可展示的来源。"
            empty.font = Typography.caption
            empty.textColor = Theme.Colors.textSecondary
            empty.numberOfLines = 0
            stack.addArrangedSubview(empty)
        } else {
            for evidence in item.evidence {
                let quote = UILabel()
                let quoted = evidence.quote ?? "（无原话）"
                quote.text = "“\(quoted)”"
                quote.font = Typography.body
                quote.textColor = Theme.Colors.textSecondary
                quote.numberOfLines = 0
                quote.backgroundColor = Theme.Colors.surface
                quote.layer.cornerRadius = Radius.card / 2
                quote.layer.masksToBounds = true
                quote.setContentHuggingPriority(.required, for: .vertical)
                let padded = UIView()
                padded.backgroundColor = Theme.Colors.surface
                padded.layer.cornerRadius = Radius.card / 2
                quote.translatesAutoresizingMaskIntoConstraints = false
                padded.addSubview(quote)
                NSLayoutConstraint.activate([
                    quote.topAnchor.constraint(equalTo: padded.topAnchor, constant: Spacing.xs),
                    quote.bottomAnchor.constraint(equalTo: padded.bottomAnchor, constant: -Spacing.xs),
                    quote.leadingAnchor.constraint(equalTo: padded.leadingAnchor, constant: Spacing.sm),
                    quote.trailingAnchor.constraint(equalTo: padded.trailingAnchor, constant: -Spacing.sm),
                ])
                stack.addArrangedSubview(padded)
            }
        }

        let actions = UIStackView()
        actions.axis = .horizontal
        actions.spacing = Spacing.sm
        let edit = UIButton(type: .system)
        edit.setTitle("编辑", for: .normal)
        edit.titleLabel?.font = Typography.body
        edit.isEnabled = writesEnabled
        edit.addTarget(self, action: #selector(startEdit), for: .touchUpInside)
        let forget = UIButton(type: .system)
        forget.setTitle("忘记", for: .normal)
        forget.titleLabel?.font = Typography.body
        forget.tintColor = Theme.Colors.error
        forget.addTarget(self, action: #selector(confirmForget), for: .touchUpInside)
        actions.addArrangedSubview(edit)
        actions.addArrangedSubview(forget)
        actions.addArrangedSubview(UIView())
        stack.addArrangedSubview(actions)
    }

    @objc private func startEdit() {
        let alert = UIAlertController(
            title: "编辑记忆",
            message: "保存后标记为「你已确认」，自动抽取不会覆盖。",
            preferredStyle: .alert
        )
        alert.addTextField { field in
            field.text = self.item.content
            field.placeholder = "记忆内容"
        }
        alert.addTextField { field in
            field.text = self.item.keywords.joined(separator: ", ")
            field.placeholder = "检索关键词（逗号分隔）"
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "保存", style: .default) { [weak self, weak alert] _ in
            guard let self else { return }
            let content = (alert?.textFields?.first?.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !content.isEmpty else { return }
            let rawKeywords = alert?.textFields?.last?.text ?? ""
            let keywords = rawKeywords
                .components(separatedBy: CharacterSet(charactersIn: ",，\n"))
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
            Task { @MainActor in
                do {
                    self.item = try await self.repository.update(
                        workspaceId: self.workspaceId,
                        id: self.item.id,
                        content: content,
                        keywords: keywords
                    )
                    self.onChanged()
                    self.render()
                } catch {
                    self.presentError(error)
                }
            }
        })
        present(alert, animated: true)
    }

    @objc private func confirmForget() {
        let alert = UIAlertController(
            title: "忘记这条记忆？",
            message: "会归档这条记忆，并阻止后续从相同主题或原话重新抽取。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "确认忘记", style: .destructive) { [weak self] _ in
            guard let self else { return }
            Task { @MainActor in
                do {
                    try await self.repository.forget(workspaceId: self.workspaceId, id: self.item.id)
                    self.onChanged()
                    self.navigationController?.popViewController(animated: true)
                } catch {
                    self.presentError(error)
                }
            }
        })
        present(alert, animated: true)
    }

    private func presentError(_ error: Error) {
        let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        let alert = UIAlertController(title: "操作失败", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }
}
