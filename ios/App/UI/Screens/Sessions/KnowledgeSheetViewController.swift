import PabootProtocol
import UIKit

private enum KnowledgeRowItem: Equatable {
    case doc(KnowledgeDocDto)
    case repoInstructions(WorkspaceInstructionsDto)
}

private struct KnowledgeDirectorySection: Equatable {
    let key: String
    let title: String
    let items: [KnowledgeRowItem]
}

private let directoryOrder: [(key: String, title: String)] = [
    ("", "工作区总览"),
    ("conventions", "conventions/ · 规范"),
    ("requirements", "requirements/ · 需求"),
    ("knowledge", "knowledge/ · 资料"),
    ("plans", "plans/ · 方案"),
]

private func topDirectory(of path: String) -> String {
    guard let slash = path.firstIndex(of: "/") else { return "" }
    return String(path[..<slash])
}

private func relativePath(_ path: String, in topDir: String) -> String {
    guard !topDir.isEmpty else { return path }
    let prefix = "\(topDir)/"
    return path.hasPrefix(prefix) ? String(path.dropFirst(prefix.count)) : path
}

private func buildKnowledgeSections(
    from documents: [KnowledgeDocDto],
    repoInstructions: WorkspaceInstructionsDto?,
    query: String
) -> [KnowledgeDirectorySection] {
    let visible = documents.filter { $0.reviewStatus != "missing" }
    let hasWorkspaceOverview = visible.contains { $0.path == "WORKSPACE.md" }
    var buckets: [String: [KnowledgeDocDto]] = [:]
    for doc in visible {
        buckets[topDirectory(of: doc.path), default: []].append(doc)
    }
    var sections: [KnowledgeDirectorySection] = []
    if !hasWorkspaceOverview,
       let inst = repoInstructions,
       inst.backing != "workspace_doc",
       let source = inst.source,
       !source.isEmpty
    {
        let matchesQuery = query.isEmpty
            || source.localizedCaseInsensitiveContains(query)
            || inst.content.localizedCaseInsensitiveContains(query)
        if matchesQuery {
            let existingOverview = (buckets.removeValue(forKey: "") ?? [])
                .sorted { $0.path < $1.path }
                .map { KnowledgeRowItem.doc($0) }
            sections.append(
                KnowledgeDirectorySection(
                    key: "",
                    title: "工作区总览",
                    items: [.repoInstructions(inst)] + existingOverview
                )
            )
        }
    }
    for entry in directoryOrder {
        guard let docs = buckets.removeValue(forKey: entry.key), !docs.isEmpty else { continue }
        sections.append(
            KnowledgeDirectorySection(
                key: entry.key,
                title: entry.title,
                items: docs.sorted { $0.path < $1.path }.map { .doc($0) }
            )
        )
    }
    for key in buckets.keys.sorted() {
        guard let docs = buckets[key], !docs.isEmpty else { continue }
        sections.append(
            KnowledgeDirectorySection(
                key: key,
                title: "\(key)/",
                items: docs.sorted { $0.path < $1.path }.map { .doc($0) }
            )
        )
    }
    return sections
}

/// K0 knowledge directory browser (read-only on mobile; editing stays on desktop).
final class KnowledgeListViewController: UIViewController, UITableViewDataSource, UITableViewDelegate {
    private let repository = KnowledgeRepository()
    private let workspaceRepository = WorkspaceRepository()
    private let workspaceId: String
    private let workspaceName: String

    private let searchBar = UISearchBar()
    private let tableView = UITableView(frame: .zero, style: .insetGrouped)
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let emptyLabel = UILabel()

    private var documents: [KnowledgeDocDto] = []
    private var sections: [KnowledgeDirectorySection] = []
    private var query = ""
    private var hasLoaded = false
    private var loadGeneration = 0

    init(workspaceId: String, workspaceName: String) {
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "知识库"
        view.backgroundColor = Theme.Colors.background
        configureLayout()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        load()
    }

    private func configureLayout() {
        searchBar.placeholder = "搜索标题、路径或正文"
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
        emptyLabel.isHidden = true
        emptyLabel.numberOfLines = 0
        emptyLabel.textAlignment = .center
        emptyLabel.font = Typography.caption
        emptyLabel.textColor = Theme.Colors.textSecondary

        view.addSubview(searchBar)
        view.addSubview(tableView)
        view.addSubview(spinner)
        view.addSubview(emptyLabel)

        NSLayoutConstraint.activate([
            searchBar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: Spacing.xs),
            searchBar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.md),
            searchBar.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.md),

            tableView.topAnchor.constraint(equalTo: searchBar.bottomAnchor, constant: Spacing.xs),
            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            tableView.bottomAnchor.constraint(equalTo: view.bottomAnchor),

            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),

            emptyLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            emptyLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.lg),
            emptyLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.lg),
        ])
    }

    @objc private func load() {
        loadGeneration += 1
        let generation = loadGeneration
        let activeQuery = query
        if !hasLoaded {
            spinner.startAnimating()
        }
        Task {
            do {
                async let docsTask = repository.list(
                    workspaceId: workspaceId,
                    status: nil,
                    verified: nil,
                    query: activeQuery.isEmpty ? nil : activeQuery
                )
                async let instructionsTask: WorkspaceInstructionsDto? = try? await workspaceRepository.instructions(
                    workspaceId: workspaceId
                )
                let docs = try await docsTask
                let instructions = await instructionsTask
                guard generation == loadGeneration else { return }
                hasLoaded = true
                let nextSections = buildKnowledgeSections(
                    from: docs,
                    repoInstructions: instructions,
                    query: activeQuery
                )
                if docs != documents || nextSections != sections {
                    documents = docs
                    sections = nextSections
                    UIView.performWithoutAnimation { tableView.reloadData() }
                }
                emptyLabel.text = activeQuery.isEmpty
                    ? "暂无知识文档。\n放入知识目录的 Markdown 会自动收录。"
                    : "没有匹配的文档。"
                emptyLabel.isHidden = !sections.isEmpty
            } catch {
                guard generation == loadGeneration else { return }
                hasLoaded = true
                presentError(error)
            }
            if generation == loadGeneration {
                spinner.stopAnimating()
            }
        }
    }

    private func presentError(_ error: Error) {
        let alert = UIAlertController(
            title: "加载失败",
            message: error.localizedDescription,
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }

    func numberOfSections(in tableView: UITableView) -> Int {
        sections.count
    }

    func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        sections[section].title
    }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        sections[section].items.count
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "knowledge")
            ?? UITableViewCell(style: .subtitle, reuseIdentifier: "knowledge")
        let section = sections[indexPath.section]
        switch section.items[indexPath.row] {
        case .doc(let doc):
            cell.textLabel?.text = doc.origin == "agent" ? "\(doc.title) · AI" : doc.title
            cell.detailTextLabel?.text = relativePath(doc.path, in: section.key)
        case .repoInstructions(let inst):
            let source = inst.source ?? "CLAUDE.md"
            cell.textLabel?.text = source
            cell.detailTextLabel?.text = inst.files.count > 1
                ? inst.files.joined(separator: " · ")
                : "仓库根目录 · \(source)"
        }
        cell.textLabel?.font = Typography.body
        cell.textLabel?.textColor = Theme.Colors.textPrimary
        cell.detailTextLabel?.font = Typography.caption
        cell.detailTextLabel?.textColor = Theme.Colors.textSecondary
        cell.detailTextLabel?.numberOfLines = 1
        cell.accessoryType = .disclosureIndicator
        cell.backgroundColor = Theme.Colors.surface
        return cell
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch sections[indexPath.section].items[indexPath.row] {
        case .doc(let doc):
            let detail = KnowledgeDetailViewController(workspaceId: workspaceId, documentId: doc.id)
            navigationController?.pushViewController(detail, animated: true)
        case .repoInstructions(let inst):
            let source = inst.source ?? "CLAUDE.md"
            let detail = KnowledgeDetailViewController(
                title: source,
                path: source,
                body: inst.content
            )
            navigationController?.pushViewController(detail, animated: true)
        }
    }
}

extension KnowledgeListViewController: UISearchBarDelegate {
    func searchBar(_ searchBar: UISearchBar, textDidChange searchText: String) {
        query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        NSObject.cancelPreviousPerformRequests(withTarget: self, selector: #selector(load), object: nil)
        perform(#selector(load), with: nil, afterDelay: 0.3)
    }

    func searchBarSearchButtonClicked(_ searchBar: UISearchBar) {
        searchBar.resignFirstResponder()
        load()
    }
}

/// Read-only Markdown body viewer for a knowledge document on iOS.
final class KnowledgeDetailViewController: UIViewController {
    private let repository = KnowledgeRepository()
    private let workspaceId: String?
    private let documentId: String?
    private let preloaded: (title: String, path: String, body: String)?

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var detail: KnowledgeDocDetailDto?

    init(workspaceId: String, documentId: String) {
        self.workspaceId = workspaceId
        self.documentId = documentId
        self.preloaded = nil
        super.init(nibName: nil, bundle: nil)
    }

    init(title: String, path: String, body: String) {
        self.workspaceId = nil
        self.documentId = nil
        self.preloaded = (title: title, path: path, body: body)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "文档详情"
        view.backgroundColor = Theme.Colors.background
        configureLayout()
        load()
    }

    private func configureLayout() {
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        contentStack.axis = .vertical
        contentStack.spacing = Spacing.sm
        contentStack.translatesAutoresizingMaskIntoConstraints = false
        spinner.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(scrollView)
        view.addSubview(spinner)
        scrollView.addSubview(contentStack)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.lg),
            contentStack.bottomAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.bottomAnchor,
                constant: -Spacing.lg
            ),
            contentStack.leadingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.leadingAnchor,
                constant: Spacing.lg
            ),
            contentStack.trailingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.trailingAnchor,
                constant: -Spacing.lg
            ),
            contentStack.widthAnchor.constraint(
                equalTo: scrollView.frameLayoutGuide.widthAnchor,
                constant: -Spacing.lg * 2
            ),

            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
    }

    private func load() {
        if preloaded != nil {
            rebuild()
            return
        }
        guard let workspaceId, let documentId else { return }
        spinner.startAnimating()
        Task {
            do {
                detail = try await repository.detail(workspaceId: workspaceId, id: documentId)
                rebuild()
            } catch {
                presentError(error)
            }
            spinner.stopAnimating()
        }
    }

    private func rebuild() {
        contentStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let docTitle: String
        let docPath: String
        let docBody: String
        if let preloaded {
            docTitle = preloaded.title
            docPath = preloaded.path
            docBody = preloaded.body
        } else if let detail {
            docTitle = detail.doc.title
            docPath = detail.doc.path
            docBody = detail.body
        } else {
            return
        }

        let titleLabel = UILabel()
        titleLabel.text = docTitle
        titleLabel.font = Typography.cardTitle
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.numberOfLines = 0
        contentStack.addArrangedSubview(titleLabel)

        let pathLabel = UILabel()
        pathLabel.text = docPath.split(separator: "/").joined(separator: " / ")
        pathLabel.font = Typography.caption
        pathLabel.textColor = Theme.Colors.textSecondary
        pathLabel.numberOfLines = 0
        contentStack.addArrangedSubview(pathLabel)

        let body = UILabel()
        body.text = docBody.isEmpty ? "（正文为空）" : docBody
        body.font = Typography.code
        body.textColor = Theme.Colors.textPrimary
        body.numberOfLines = 0
        contentStack.addArrangedSubview(body)
    }

    private func presentError(_ error: Error) {
        let alert = UIAlertController(
            title: "操作失败",
            message: error.localizedDescription,
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }
}
