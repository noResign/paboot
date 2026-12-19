import Combine
import PabootClient
import PabootProtocol
import UIKit

// Global todos live inside the 任务 tab, beside scheduled tasks. This file holds
// the repository, view model, list screen, detail screen and the tab hub; keep
// them together so the feature is one pbxproj entry.

final class TodoRepository {
    private let session: DaemonSession

    init(session: DaemonSession = .shared) {
        self.session = session
    }

    func list() async throws -> [TodoDto] {
        let client = try clientOrThrow()
        do {
            return try await client.api.todos(status: "all").todos
        } catch {
            throw map(error)
        }
    }

    func create(title: String, priority: String, workspaceId: String?) async throws -> TodoDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.createTodo(
                CreateTodoRequest(title: title, priority: priority, workspaceId: workspaceId)
            ).todo
        } catch {
            throw map(error)
        }
    }

    func update(id: String, body: UpdateTodoRequest) async throws -> TodoDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.updateTodo(id: id, body: body).todo
        } catch {
            throw map(error)
        }
    }

    func delete(id: String) async throws {
        let client = try clientOrThrow()
        do {
            _ = try await client.api.deleteTodo(id: id)
        } catch {
            throw map(error)
        }
    }

    func addSubtask(id: String, title: String) async throws -> TodoDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.addTodoSubtask(id: id, title: title).todo
        } catch {
            throw map(error)
        }
    }

    func toggleSubtask(id: String, subtaskId: String, done: Bool) async throws -> TodoDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.updateTodoSubtask(id: id, subtaskId: subtaskId, done: done).todo
        } catch {
            throw map(error)
        }
    }

    func deleteSubtask(id: String, subtaskId: String) async throws -> TodoDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.deleteTodoSubtask(id: id, subtaskId: subtaskId).todo
        } catch {
            throw map(error)
        }
    }

    private func clientOrThrow() throws -> PabootClient {
        guard let client = session.client else {
            throw SessionRepositoryError.notConnected
        }
        return client
    }

    private func map(_ error: Error) -> SessionRepositoryError {
        guard let error = error as? PabootError else {
            return .failed(error.localizedDescription)
        }
        switch error {
        case .http(let status, _) where status == 401 || status == 403:
            return .unauthorized
        case .http(let status, let apiError):
            return .failed(apiError?.message ?? apiError?.error ?? "HTTP \(status)")
        case .transport, .invalidResponse, .invalidURL, .decoding, .cancelled:
            return .failed(error.localizedDescription)
        }
    }
}

@MainActor
final class TodosViewModel {
    struct State {
        var todos: [TodoDto] = []
        var workspaceNames: [String: String] = [:]
        var isLoading = true
        var error: String?
        var message: String?
    }

    @Published private(set) var state = State()

    private let repository: TodoRepository
    private let workspaceRepository: WorkspaceRepository
    private var loadGeneration = 0

    init(
        repository: TodoRepository = TodoRepository(),
        workspaceRepository: WorkspaceRepository = WorkspaceRepository()
    ) {
        self.repository = repository
        self.workspaceRepository = workspaceRepository
    }

    func load(showLoading: Bool) async {
        loadGeneration += 1
        let generation = loadGeneration
        if showLoading {
            state.isLoading = true
        }
        defer {
            if generation == loadGeneration {
                state.isLoading = false
            }
        }
        await loadWorkspaces()
        do {
            let todos = try await repository.list()
            guard generation == loadGeneration else { return }
            state.todos = todos
            state.error = nil
        } catch {
            guard generation == loadGeneration else { return }
            state.error = error.localizedDescription
        }
    }

    func create(title: String, priority: String) async {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        // Stamp the todo with this device's selected workspace so its source
        // reads the workspace name instead of 「个人」. Only send ids the daemon
        // has confirmed — a stale local selection must not make creation fail.
        let workspaceId = WorkspaceSelection.shared.selectedId.flatMap {
            state.workspaceNames[$0] == nil ? nil : $0
        }
        do {
            upsert(try await repository.create(title: trimmed, priority: priority, workspaceId: workspaceId))
        } catch {
            state.message = error.localizedDescription
        }
    }

    func setStatus(_ todo: TodoDto, done: Bool) async {
        do {
            upsert(try await repository.update(id: todo.id, body: UpdateTodoRequest(status: done ? "done" : "open")))
        } catch {
            state.message = error.localizedDescription
        }
    }

    @discardableResult
    func update(id: String, body: UpdateTodoRequest) async -> Bool {
        do {
            upsert(try await repository.update(id: id, body: body))
            return true
        } catch {
            state.message = error.localizedDescription
            return false
        }
    }

    func delete(id: String) async {
        do {
            try await repository.delete(id: id)
            state.todos.removeAll { $0.id == id }
        } catch {
            state.message = error.localizedDescription
        }
    }

    func addSubtask(id: String, title: String) async {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do {
            upsert(try await repository.addSubtask(id: id, title: trimmed))
        } catch {
            state.message = error.localizedDescription
        }
    }

    func toggleSubtask(id: String, subtaskId: String, done: Bool) async {
        do {
            upsert(try await repository.toggleSubtask(id: id, subtaskId: subtaskId, done: done))
        } catch {
            state.message = error.localizedDescription
        }
    }

    func deleteSubtask(id: String, subtaskId: String) async {
        do {
            upsert(try await repository.deleteSubtask(id: id, subtaskId: subtaskId))
        } catch {
            state.message = error.localizedDescription
        }
    }

    func clearMessage() {
        state.message = nil
    }

    func workspaceName(_ id: String?) -> String {
        guard let id else { return "个人" }
        return state.workspaceNames[id] ?? "已删除工作区"
    }

    private func loadWorkspaces() async {
        guard state.workspaceNames.isEmpty else { return }
        guard let workspaces = try? await workspaceRepository.listWorkspaces() else { return }
        state.workspaceNames = Dictionary(uniqueKeysWithValues: workspaces.map { ($0.id, $0.name) })
    }

    private func upsert(_ todo: TodoDto) {
        if let index = state.todos.firstIndex(where: { $0.id == todo.id }) {
            state.todos[index] = todo
        } else {
            state.todos.insert(todo, at: 0)
        }
    }
}

private let todoPriorityValues = ["none", "low", "medium", "high"]
private let todoPriorityLabels = ["无", "低", "中", "高"]

private func todoPriorityLabel(_ value: String) -> String {
    guard let index = todoPriorityValues.firstIndex(of: value) else { return "无" }
    return todoPriorityLabels[index]
}

private func todoDueLabel(_ ms: Int64) -> String {
    let formatter = DateFormatter()
    formatter.dateFormat = "MM-dd HH:mm"
    return formatter.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
}

private func todoIsOverdue(_ todo: TodoDto) -> Bool {
    guard let due = todo.dueAt else { return false }
    return todo.status == "open" && due < Int64(Date().timeIntervalSince1970 * 1000)
}

// MARK: - Chips

/// FilterChip-style pill shared by the status filter, the priority pickers and
/// the composer — the UIKit counterpart of Android's `FilterChip`.
private final class TodoChipButton: UIButton {
    var isOn = false {
        didSet { applySelection() }
    }

    init(title: String) {
        super.init(frame: .zero)
        var configuration = UIButton.Configuration.plain()
        configuration.title = title
        configuration.titleLineBreakMode = .byTruncatingTail
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 5, leading: 13, bottom: 5, trailing: 13)
        configuration.background.cornerRadius = 15
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var result = incoming
            result.font = Typography.body
            return result
        }
        self.configuration = configuration
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(greaterThanOrEqualToConstant: 30).isActive = true
        // Chips keep their title on one line: without these priorities the
        // surrounding header stack squeezes them and the title wraps
        // character by character (Android's FilterChip always sizes to its
        // label).
        setContentHuggingPriority(.required, for: .horizontal)
        setContentCompressionResistancePriority(.required, for: .horizontal)
        titleLabel?.numberOfLines = 1
        applySelection()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func applySelection() {
        guard var configuration = configuration else { return }
        configuration.baseForegroundColor = isOn ? Theme.Colors.primary : Theme.Colors.textSecondary
        configuration.background.backgroundColor = isOn ? Theme.Colors.primarySubtle : Theme.Colors.surface
        configuration.background.strokeColor = isOn ? .clear : Theme.Colors.border
        configuration.background.strokeWidth = isOn ? 0 : 1
        self.configuration = configuration
    }
}

// MARK: - List

final class TodosViewController: UIViewController {
    private let viewModel: TodosViewModel
    private let tableView = UITableView(frame: .zero, style: .plain)
    private let refreshControl = UIRefreshControl()
    private let topStack = UIStackView()
    private let messageRow = UIStackView()
    private let messageLabel = UILabel()
    private let headerRow = UIStackView()
    private let filterStack = UIStackView()
    private var filterChips: [(value: String, chip: TodoChipButton)] = []
    private let newButton = UIButton(type: .system)
    private let placeholderContainer = UIView()
    private let placeholderStack = UIStackView()
    private let placeholderSpinner = UIActivityIndicatorView(style: .medium)
    private let placeholderTitle = UILabel()
    private let placeholderMessage = UILabel()
    private let placeholderAction = UIButton(type: .system)
    private var placeholderActionHandler: (() -> Void)?
    private var cancellables = Set<AnyCancellable>()
    /// 当前启动期间记住筛选状态，下次启动默认回到全部。
    private static var rememberedStatusFilter = "all"
    private var visible: [TodoDto] = []
    private var statusFilter = TodosViewController.rememberedStatusFilter

    /// Default arguments are evaluated in a nonisolated context, so the
    /// `@MainActor` view model is constructed inside the (isolated) init body.
    init() {
        self.viewModel = TodosViewModel()
        super.init(nibName: nil, bundle: nil)
    }

    init(viewModel: TodosViewModel) {
        self.viewModel = viewModel
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.Colors.background
        configureHeader()
        configurePlaceholder()
        configureTable()
        bind()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        Task { await viewModel.load(showLoading: viewModel.state.todos.isEmpty) }
    }

    // MARK: Header

    private func configureHeader() {
        messageLabel.font = Typography.caption
        messageLabel.textColor = Theme.Colors.error
        messageLabel.numberOfLines = 0

        var dismissConfiguration = UIButton.Configuration.plain()
        dismissConfiguration.title = "知道了"
        dismissConfiguration.baseForegroundColor = Theme.Colors.primary
        dismissConfiguration.contentInsets = NSDirectionalEdgeInsets(top: 4, leading: 8, bottom: 4, trailing: 0)
        dismissConfiguration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var result = incoming
            result.font = Typography.caption
            return result
        }
        let dismissButton = UIButton(configuration: dismissConfiguration)
        dismissButton.setContentHuggingPriority(.required, for: .horizontal)
        dismissButton.setContentCompressionResistancePriority(.required, for: .horizontal)
        dismissButton.addAction(UIAction { [weak self] _ in
            self?.viewModel.clearMessage()
        }, for: .touchUpInside)

        let messageSpacer = UIView()
        messageSpacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        messageRow.axis = .horizontal
        messageRow.alignment = .center
        messageRow.spacing = Spacing.xs
        messageRow.addArrangedSubview(messageLabel)
        messageRow.addArrangedSubview(messageSpacer)
        messageRow.addArrangedSubview(dismissButton)
        messageRow.isHidden = true

        filterStack.axis = .horizontal
        filterStack.alignment = .center
        filterStack.spacing = Spacing.xs
        filterStack.setContentHuggingPriority(.required, for: .horizontal)
        filterStack.setContentCompressionResistancePriority(.required, for: .horizontal)
        for (value, title) in [("all", "全部"), ("open", "未完成"), ("done", "已完成")] {
            let chip = TodoChipButton(title: title)
            chip.isOn = value == statusFilter
            chip.addAction(UIAction { [weak self] _ in self?.selectFilter(value) }, for: .touchUpInside)
            filterStack.addArrangedSubview(chip)
            filterChips.append((value, chip))
        }

        var newConfiguration = UIButton.Configuration.plain()
        newConfiguration.title = "新建"
        newConfiguration.image = UIImage(
            systemName: "plus",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
        )
        newConfiguration.imagePadding = 4
        newConfiguration.baseForegroundColor = Theme.Colors.primary
        newConfiguration.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 8, bottom: 6, trailing: 0)
        newConfiguration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var result = incoming
            result.font = Typography.body
            return result
        }
        newButton.configuration = newConfiguration
        newButton.setContentHuggingPriority(.required, for: .horizontal)
        newButton.setContentCompressionResistancePriority(.required, for: .horizontal)
        newButton.addAction(UIAction { [weak self] _ in self?.presentComposer() }, for: .touchUpInside)

        let headerSpacer = UIView()
        headerSpacer.setContentHuggingPriority(UILayoutPriority(1), for: .horizontal)
        headerSpacer.setContentCompressionResistancePriority(UILayoutPriority(1), for: .horizontal)
        headerRow.axis = .horizontal
        headerRow.alignment = .center
        headerRow.spacing = Spacing.xs
        headerRow.addArrangedSubview(filterStack)
        headerRow.addArrangedSubview(headerSpacer)
        headerRow.addArrangedSubview(newButton)

        topStack.axis = .vertical
        topStack.spacing = Spacing.xs
        topStack.addArrangedSubview(messageRow)
        topStack.addArrangedSubview(headerRow)
        topStack.translatesAutoresizingMaskIntoConstraints = false
    }

    // MARK: Placeholder

    private func configurePlaceholder() {
        placeholderSpinner.color = Theme.Colors.textMuted

        placeholderTitle.font = Typography.cardTitle
        placeholderTitle.textColor = Theme.Colors.textPrimary
        placeholderTitle.textAlignment = .center
        placeholderTitle.numberOfLines = 0

        placeholderMessage.font = Typography.body
        placeholderMessage.textColor = Theme.Colors.textSecondary
        placeholderMessage.textAlignment = .center
        placeholderMessage.numberOfLines = 0

        var actionConfiguration = UIButton.Configuration.bordered()
        actionConfiguration.title = "重试"
        actionConfiguration.baseForegroundColor = Theme.Colors.primary
        placeholderAction.configuration = actionConfiguration
        placeholderAction.addAction(UIAction { [weak self] _ in
            self?.placeholderActionHandler?()
        }, for: .touchUpInside)

        placeholderStack.axis = .vertical
        placeholderStack.alignment = .center
        placeholderStack.spacing = Spacing.xs
        placeholderStack.translatesAutoresizingMaskIntoConstraints = false
        for view in [placeholderSpinner, placeholderTitle, placeholderMessage, placeholderAction] {
            placeholderStack.addArrangedSubview(view)
        }
        placeholderContainer.addSubview(placeholderStack)
        NSLayoutConstraint.activate([
            placeholderStack.centerXAnchor.constraint(equalTo: placeholderContainer.centerXAnchor),
            placeholderStack.centerYAnchor.constraint(equalTo: placeholderContainer.centerYAnchor),
            placeholderStack.leadingAnchor.constraint(
                greaterThanOrEqualTo: placeholderContainer.leadingAnchor,
                constant: Spacing.xl
            ),
            placeholderStack.trailingAnchor.constraint(
                lessThanOrEqualTo: placeholderContainer.trailingAnchor,
                constant: -Spacing.xl
            ),
        ])
    }

    private func configureTable() {
        tableView.dataSource = self
        tableView.delegate = self
        tableView.register(TodoCell.self, forCellReuseIdentifier: "todo")
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 88
        tableView.separatorStyle = .none
        tableView.backgroundColor = Theme.Colors.background
        tableView.contentInset = UIEdgeInsets(top: 0, left: 0, bottom: Spacing.lg, right: 0)
        tableView.translatesAutoresizingMaskIntoConstraints = false
        refreshControl.addTarget(self, action: #selector(pullRefresh), for: .valueChanged)
        tableView.refreshControl = refreshControl

        view.addSubview(topStack)
        view.addSubview(tableView)
        NSLayoutConstraint.activate([
            topStack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: Spacing.xxs),
            topStack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.md),
            topStack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.md),
            tableView.topAnchor.constraint(equalTo: topStack.bottomAnchor, constant: Spacing.xxs),
            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            tableView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    private func bind() {
        viewModel.$state
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.render() }
            .store(in: &cancellables)
    }

    // MARK: State

    private func render() {
        guard isViewLoaded else { return }
        messageLabel.text = viewModel.state.message
        messageRow.isHidden = viewModel.state.message == nil
        rebuildVisible()
    }

    private func rebuildVisible() {
        let todos = viewModel.state.todos
        switch statusFilter {
        case "open":
            visible = todos.filter { $0.status == "open" }
        case "done":
            visible = todos.filter { $0.status == "done" }
        default:
            visible = todos
        }
        tableView.reloadData()
        updatePlaceholder()
    }

    private func selectFilter(_ value: String) {
        guard statusFilter != value else { return }
        statusFilter = value
        TodosViewController.rememberedStatusFilter = value
        for entry in filterChips {
            entry.chip.isOn = entry.value == value
        }
        rebuildVisible()
    }

    private func updatePlaceholder() {
        let state = viewModel.state
        if state.isLoading && state.todos.isEmpty {
            showPlaceholder(loading: true)
        } else if let error = state.error, state.todos.isEmpty {
            showPlaceholder(
                loading: false,
                message: error,
                actionTitle: "重试",
                action: { [weak self] in
                    guard let self else { return }
                    Task { await self.viewModel.load(showLoading: true) }
                }
            )
        } else if visible.isEmpty {
            let emptyTitle: String
            switch statusFilter {
            case "done": emptyTitle = "还没有已完成的待办"
            case "open": emptyTitle = "没有未完成的待办"
            default: emptyTitle = "还没有待办"
            }
            showPlaceholder(
                loading: false,
                title: emptyTitle,
                message: "点右上角「新建」添加，或让 agent 通过 paboot_todos 工具创建。"
            )
        } else {
            tableView.backgroundView = nil
        }
    }

    private func showPlaceholder(
        loading: Bool,
        title: String? = nil,
        message: String? = nil,
        actionTitle: String? = nil,
        action: (() -> Void)? = nil
    ) {
        if loading {
            placeholderSpinner.isHidden = false
            placeholderSpinner.startAnimating()
        } else {
            placeholderSpinner.stopAnimating()
            placeholderSpinner.isHidden = true
        }
        placeholderTitle.text = title
        placeholderTitle.isHidden = title == nil
        placeholderMessage.text = message
        placeholderMessage.isHidden = message == nil
        placeholderAction.configuration?.title = actionTitle
        placeholderAction.isHidden = actionTitle == nil
        placeholderActionHandler = action
        tableView.backgroundView = placeholderContainer
    }

    @objc private func pullRefresh() {
        Task {
            await viewModel.load(showLoading: false)
            refreshControl.endRefreshing()
        }
    }

    // MARK: Navigation

    private func presentComposer() {
        let composer = TodoComposerViewController { [weak self] title, priority in
            Task { await self?.viewModel.create(title: title, priority: priority) }
        }
        let navigation = UINavigationController(rootViewController: composer)
        navigation.modalPresentationStyle = .pageSheet
        if let sheet = navigation.sheetPresentationController {
            // The title field takes focus on appear; a medium detent would be
            // covered by the keyboard, so the composer opens at full height.
            sheet.detents = [.large()]
            sheet.prefersGrabberVisible = true
            sheet.preferredCornerRadius = Radius.sheet
        }
        present(navigation, animated: true)
    }

    private func presentDetail(_ todo: TodoDto) {
        let detail = TodoDetailViewController(todo: todo, viewModel: viewModel)
        let navigation = UINavigationController(rootViewController: detail)
        navigation.modalPresentationStyle = .pageSheet
        if let sheet = navigation.sheetPresentationController {
            sheet.detents = [.medium(), .large()]
            sheet.prefersGrabberVisible = true
            sheet.preferredCornerRadius = Radius.sheet
        }
        present(navigation, animated: true)
    }
}

extension TodosViewController: UITableViewDataSource, UITableViewDelegate {
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        visible.count
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "todo", for: indexPath) as! TodoCell
        let todo = visible[indexPath.row]
        cell.configure(todo: todo, workspaceName: viewModel.workspaceName(todo.workspaceId))
        cell.onToggle = { [weak self] in
            guard let self else { return }
            Task { await self.viewModel.setStatus(todo, done: todo.status != "done") }
        }
        return cell
    }

    func tableView(
        _ tableView: UITableView,
        trailingSwipeActionsConfigurationForRowAt indexPath: IndexPath
    ) -> UISwipeActionsConfiguration? {
        let todo = visible[indexPath.row]
        let action = UIContextualAction(style: .destructive, title: "删除") { [weak self] _, _, completion in
            guard let self else {
                completion(false)
                return
            }
            Task {
                await self.viewModel.delete(id: todo.id)
                completion(true)
            }
        }
        // Reveal the button and wait for a tap — a full swipe must not delete
        // a todo by accident.
        let configuration = UISwipeActionsConfiguration(actions: [action])
        configuration.performsFirstActionWithFullSwipe = false
        return configuration
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        presentDetail(visible[indexPath.row])
    }
}

// MARK: - Cell

final class TodoCell: UITableViewCell {
    private let card = UIView()
    private let checkButton = UIButton(type: .system)
    private let titleLabel = UILabel()
    private let metaLabel = UILabel()
    private let tagsLabel = UILabel()
    private let sourceLabel = UILabel()
    var onToggle: (() -> Void)?

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = Radius.card
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.cgColor
        card.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(card)
        NSLayoutConstraint.activate([
            card.topAnchor.constraint(equalTo: contentView.topAnchor, constant: Spacing.xxs),
            card.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -Spacing.xxs),
            card.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            card.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
        ])

        var checkConfiguration = UIButton.Configuration.plain()
        checkConfiguration.contentInsets = .zero
        checkConfiguration.image = UIImage(
            systemName: "circle",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .regular)
        )
        checkButton.configuration = checkConfiguration
        checkButton.translatesAutoresizingMaskIntoConstraints = false
        checkButton.addAction(UIAction { [weak self] _ in self?.onToggle?() }, for: .touchUpInside)

        titleLabel.font = Typography.cardTitle
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.numberOfLines = 2

        metaLabel.font = Typography.caption
        metaLabel.textColor = Theme.Colors.textSecondary
        metaLabel.numberOfLines = 1

        tagsLabel.font = Typography.caption
        tagsLabel.textColor = Theme.Colors.primary
        tagsLabel.numberOfLines = 1
        tagsLabel.lineBreakMode = .byTruncatingTail

        sourceLabel.font = Typography.caption
        sourceLabel.textColor = Theme.Colors.textSecondary
        sourceLabel.numberOfLines = 1

        let textStack = UIStackView(arrangedSubviews: [titleLabel, metaLabel, tagsLabel, sourceLabel])
        textStack.axis = .vertical
        textStack.spacing = 3

        let row = UIStackView(arrangedSubviews: [checkButton, textStack])
        row.axis = .horizontal
        row.alignment = .top
        row.spacing = Spacing.xs
        row.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(row)
        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: card.topAnchor, constant: Spacing.sm),
            row.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -Spacing.sm),
            row.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: Spacing.sm),
            row.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -Spacing.sm),
            checkButton.widthAnchor.constraint(equalToConstant: 28),
            checkButton.heightAnchor.constraint(equalToConstant: 28),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(todo: TodoDto, workspaceName: String) {
        let done = todo.status == "done"
        checkButton.configuration?.image = UIImage(
            systemName: done ? "checkmark.circle.fill" : "circle",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .regular)
        )
        checkButton.configuration?.baseForegroundColor = done ? Theme.Colors.primary : Theme.Colors.textMuted
        checkButton.accessibilityLabel = done ? "标为未完成" : "标为完成"

        if done {
            titleLabel.attributedText = NSAttributedString(
                string: todo.title,
                attributes: [
                    .font: Typography.cardTitle,
                    .foregroundColor: Theme.Colors.textSecondary,
                    .strikethroughStyle: NSUnderlineStyle.single.rawValue,
                ]
            )
        } else {
            titleLabel.attributedText = nil
            titleLabel.text = todo.title
            titleLabel.textColor = Theme.Colors.textPrimary
        }

        metaLabel.attributedText = metaLine(todo)
        metaLabel.isHidden = (metaLabel.attributedText?.length ?? 0) == 0

        if todo.tags.isEmpty {
            tagsLabel.isHidden = true
        } else {
            tagsLabel.isHidden = false
            tagsLabel.text = todo.tags.map { "#\($0)" }.joined(separator: " ")
        }
        sourceLabel.text = "\(todo.source == "ai" ? "AI" : "我") · \(workspaceName)"
    }

    private func metaLine(_ todo: TodoDto) -> NSAttributedString {
        var parts: [(text: String, color: UIColor)] = []
        if todo.priority != "none" {
            parts.append((
                "优先级\(todoPriorityLabel(todo.priority))",
                todo.priority == "high" ? Theme.Colors.error : Theme.Colors.textSecondary
            ))
        }
        if let due = todo.dueAt {
            parts.append((todoDueLabel(due), todoIsOverdue(todo) ? Theme.Colors.error : Theme.Colors.textSecondary))
        }
        if !todo.subtasks.isEmpty {
            let doneCount = todo.subtasks.filter { $0.done }.count
            parts.append(("\(doneCount)/\(todo.subtasks.count)", Theme.Colors.textSecondary))
        }
        let result = NSMutableAttributedString()
        for (index, part) in parts.enumerated() {
            if index > 0 {
                result.append(NSAttributedString(
                    string: "  ",
                    attributes: [.font: Typography.caption, .foregroundColor: Theme.Colors.textSecondary]
                ))
            }
            result.append(NSAttributedString(
                string: part.text,
                attributes: [.font: Typography.caption, .foregroundColor: part.color]
            ))
        }
        return result
    }
}

// MARK: - Composer

/// 「添加待办」sheet: a 3-line title field plus priority chips, mirroring
/// Android's `AddTodoDialog`.
final class TodoComposerViewController: UIViewController {
    private let onCreate: (String, String) -> Void
    private let titleView = UITextView()
    private let placeholderLabel = UILabel()
    private let priorityStack = UIStackView()
    private var priorityChips: [(value: String, chip: TodoChipButton)] = []
    private var priority = "none"
    private var addItem: UIBarButtonItem?

    init(onCreate: @escaping (String, String) -> Void) {
        self.onCreate = onCreate
        super.init(nibName: nil, bundle: nil)
        title = "添加待办"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.Colors.background

        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "取消",
            style: .plain,
            target: self,
            action: #selector(cancelTapped)
        )
        let add = UIBarButtonItem(title: "添加", style: .done, target: self, action: #selector(addTapped))
        add.isEnabled = false
        navigationItem.rightBarButtonItem = add
        addItem = add

        titleView.font = Typography.body
        titleView.textColor = Theme.Colors.textPrimary
        titleView.backgroundColor = Theme.Colors.surface
        titleView.layer.cornerRadius = Radius.card
        titleView.layer.borderWidth = 1
        titleView.layer.borderColor = Theme.Colors.border.cgColor
        titleView.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
        titleView.delegate = self
        titleView.translatesAutoresizingMaskIntoConstraints = false
        titleView.heightAnchor.constraint(greaterThanOrEqualToConstant: 84).isActive = true

        placeholderLabel.text = "要做什么？"
        placeholderLabel.font = Typography.body
        placeholderLabel.textColor = Theme.Colors.textMuted
        placeholderLabel.translatesAutoresizingMaskIntoConstraints = false
        titleView.addSubview(placeholderLabel)
        NSLayoutConstraint.activate([
            placeholderLabel.topAnchor.constraint(equalTo: titleView.topAnchor, constant: 10),
            placeholderLabel.leadingAnchor.constraint(equalTo: titleView.leadingAnchor, constant: 13),
        ])

        let priorityCaption = UILabel()
        priorityCaption.text = "优先级"
        priorityCaption.font = Typography.caption
        priorityCaption.textColor = Theme.Colors.textSecondary

        priorityStack.axis = .horizontal
        priorityStack.spacing = Spacing.xs
        priorityStack.alignment = .center
        for value in todoPriorityValues {
            let chip = TodoChipButton(title: todoPriorityLabel(value))
            chip.isOn = value == priority
            chip.addAction(UIAction { [weak self] _ in self?.selectPriority(value) }, for: .touchUpInside)
            priorityStack.addArrangedSubview(chip)
            priorityChips.append((value, chip))
        }

        let stack = UIStackView(arrangedSubviews: [titleView, priorityCaption, priorityStack])
        stack.axis = .vertical
        stack.spacing = Spacing.sm
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: Spacing.lg),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.lg),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.lg),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        titleView.becomeFirstResponder()
    }

    @objc private func cancelTapped() {
        dismiss(animated: true)
    }

    @objc private func addTapped() {
        let value = titleView.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        onCreate(value, priority)
        dismiss(animated: true)
    }

    private func selectPriority(_ value: String) {
        priority = value
        for entry in priorityChips {
            entry.chip.isOn = entry.value == value
        }
    }
}

extension TodoComposerViewController: UITextViewDelegate {
    func textViewDidChange(_ textView: UITextView) {
        placeholderLabel.isHidden = !textView.text.isEmpty
        addItem?.isEnabled = !textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

// MARK: - Detail

final class TodoDetailViewController: UIViewController {
    private var todo: TodoDto
    private let viewModel: TodosViewModel
    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let titleField = UITextField()
    private let priorityStack = UIStackView()
    private var priorityChips: [(value: String, chip: TodoChipButton)] = []
    private let metaLabel = UILabel()
    private let tagsField = UITextField()
    private let tagsSavedLabel = UILabel()
    private var tagsSavedGeneration = 0
    private let subtasksStack = UIStackView()
    private let newSubtaskField = UITextField()

    init(todo: TodoDto, viewModel: TodosViewModel) {
        self.todo = todo
        self.viewModel = viewModel
        super.init(nibName: nil, bundle: nil)
        title = "待办"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.Colors.background

        // Tapping anywhere that is not a control puts the keyboard away.
        let dismissTap = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
        dismissTap.cancelsTouchesInView = false
        dismissTap.delegate = self
        view.addGestureRecognizer(dismissTap)

        titleField.text = todo.title
        titleField.font = Typography.cardTitle
        titleField.textColor = Theme.Colors.textPrimary
        titleField.borderStyle = .none
        titleField.returnKeyType = .done
        titleField.clearButtonMode = .whileEditing
        titleField.delegate = self
        titleField.accessibilityLabel = "标题"

        priorityStack.axis = .horizontal
        priorityStack.spacing = Spacing.xs
        priorityStack.alignment = .center
        for value in todoPriorityValues {
            let chip = TodoChipButton(title: todoPriorityLabel(value))
            chip.isOn = value == todo.priority
            chip.addAction(UIAction { [weak self] _ in self?.changePriority(value) }, for: .touchUpInside)
            priorityStack.addArrangedSubview(chip)
            priorityChips.append((value, chip))
        }

        metaLabel.font = Typography.caption
        metaLabel.textColor = Theme.Colors.textSecondary
        metaLabel.numberOfLines = 0

        tagsField.text = todo.tags.joined(separator: ", ")
        tagsField.font = Typography.body
        tagsField.placeholder = "标签（逗号分隔）"
        tagsField.borderStyle = .roundedRect
        tagsField.clearButtonMode = .whileEditing
        tagsField.autocapitalizationType = .none
        tagsField.autocorrectionType = .no
        // Editing again invalidates the "已保存" receipt.
        tagsField.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.tagsSavedGeneration += 1
            self.tagsSavedLabel.alpha = 0
        }, for: .editingChanged)
        var saveTagsConfiguration = UIButton.Configuration.plain()
        saveTagsConfiguration.title = "保存标签"
        saveTagsConfiguration.baseForegroundColor = Theme.Colors.primary
        let saveTags = UIButton(configuration: saveTagsConfiguration)
        saveTags.setContentHuggingPriority(.required, for: .horizontal)
        saveTags.setContentCompressionResistancePriority(.required, for: .horizontal)
        saveTags.addAction(UIAction { [weak self] _ in self?.saveTagsTapped() }, for: .touchUpInside)

        // A quiet receipt next to the button: the tag save is a PATCH with no
        // visible field change, so without this it looks like nothing happened.
        tagsSavedLabel.text = "已保存"
        tagsSavedLabel.font = Typography.caption
        tagsSavedLabel.textColor = Theme.Colors.success
        tagsSavedLabel.alpha = 0
        tagsSavedLabel.isAccessibilityElement = false
        tagsSavedLabel.setContentHuggingPriority(.required, for: .horizontal)
        tagsSavedLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        let tagRow = UIStackView(arrangedSubviews: [tagsField, tagsSavedLabel, saveTags])
        tagRow.axis = .horizontal
        tagRow.alignment = .center
        tagRow.spacing = Spacing.xs

        let subtaskCaption = UILabel()
        subtaskCaption.text = "子任务"
        subtaskCaption.font = Typography.cardTitle
        subtaskCaption.textColor = Theme.Colors.textPrimary

        subtasksStack.axis = .vertical
        subtasksStack.spacing = Spacing.xxs

        newSubtaskField.font = Typography.body
        newSubtaskField.borderStyle = .roundedRect
        newSubtaskField.placeholder = "添加子任务…"
        newSubtaskField.returnKeyType = .done
        newSubtaskField.delegate = self
        var addConfiguration = UIButton.Configuration.plain()
        addConfiguration.image = UIImage(
            systemName: "plus",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
        )
        addConfiguration.baseForegroundColor = Theme.Colors.primary
        let addSubtask = UIButton(configuration: addConfiguration)
        addSubtask.accessibilityLabel = "添加子任务"
        addSubtask.addAction(UIAction { [weak self] _ in self?.addSubtaskTapped() }, for: .touchUpInside)
        let subtaskRow = UIStackView(arrangedSubviews: [newSubtaskField, addSubtask])
        subtaskRow.axis = .horizontal
        subtaskRow.alignment = .center
        subtaskRow.spacing = Spacing.xs

        contentStack.axis = .vertical
        contentStack.spacing = Spacing.sm
        // No complete/delete actions here: the status checkbox lives on the
        // list row and deletion is the row's swipe action.
        let sections: [UIView] = [
            titleField,
            priorityStack,
            metaLabel,
            tagRow,
            divider(),
            subtaskCaption,
            subtasksStack,
            subtaskRow,
        ]
        for view in sections {
            contentStack.addArrangedSubview(view)
        }
        contentStack.translatesAutoresizingMaskIntoConstraints = false

        scrollView.alwaysBounceVertical = true
        scrollView.keyboardDismissMode = .interactive
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scrollView)
        scrollView.addSubview(contentStack)
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),

            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.lg),
            contentStack.bottomAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.bottomAnchor,
                constant: -Spacing.xl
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
        ])

        render()
    }

    private func divider() -> UIView {
        let line = UIView()
        line.backgroundColor = Theme.Colors.border
        line.heightAnchor.constraint(equalToConstant: 1).isActive = true
        return line
    }

    // MARK: State

    private func render() {
        titleField.text = todo.title
        for entry in priorityChips {
            entry.chip.isOn = entry.value == todo.priority
        }
        metaLabel.attributedText = metaLine()
        rebuildSubtasks()
    }

    private func metaLine() -> NSAttributedString {
        let source = "\(todo.source == "ai" ? "AI 创建" : "手动创建") · \(viewModel.workspaceName(todo.workspaceId))"
        let result = NSMutableAttributedString(
            string: source,
            attributes: [.font: Typography.caption, .foregroundColor: Theme.Colors.textSecondary]
        )
        if let due = todo.dueAt {
            let color = todoIsOverdue(todo) ? Theme.Colors.error : Theme.Colors.textSecondary
            result.append(NSAttributedString(
                string: "  ·  截止 \(todoDueLabel(due))",
                attributes: [.font: Typography.caption, .foregroundColor: color]
            ))
        }
        return result
    }

    private func rebuildSubtasks() {
        subtasksStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for subtask in todo.subtasks {
            let check = UIButton(type: .system)
            var checkConfiguration = UIButton.Configuration.plain()
            checkConfiguration.contentInsets = .zero
            checkConfiguration.image = UIImage(
                systemName: subtask.done ? "checkmark.circle.fill" : "circle",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .regular)
            )
            checkConfiguration.baseForegroundColor = subtask.done ? Theme.Colors.primary : Theme.Colors.textMuted
            check.configuration = checkConfiguration
            check.accessibilityLabel = subtask.done ? "标为未完成" : "标为完成"
            check.widthAnchor.constraint(equalToConstant: 28).isActive = true
            check.heightAnchor.constraint(equalToConstant: 28).isActive = true
            check.addAction(UIAction { [weak self] _ in self?.toggleSubtask(subtask) }, for: .touchUpInside)

            let label = UILabel()
            label.font = Typography.body
            label.numberOfLines = 0
            if subtask.done {
                label.attributedText = NSAttributedString(
                    string: subtask.title,
                    attributes: [
                        .font: Typography.body,
                        .foregroundColor: Theme.Colors.textSecondary,
                        .strikethroughStyle: NSUnderlineStyle.single.rawValue,
                    ]
                )
            } else {
                label.text = subtask.title
                label.textColor = Theme.Colors.textPrimary
            }

            let remove = UIButton(type: .system)
            var removeConfiguration = UIButton.Configuration.plain()
            removeConfiguration.contentInsets = .zero
            removeConfiguration.image = UIImage(
                systemName: "xmark",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .regular)
            )
            removeConfiguration.baseForegroundColor = Theme.Colors.textMuted
            remove.configuration = removeConfiguration
            remove.accessibilityLabel = "删除子任务"
            remove.widthAnchor.constraint(equalToConstant: 28).isActive = true
            remove.heightAnchor.constraint(equalToConstant: 28).isActive = true
            remove.addAction(UIAction { [weak self] _ in self?.removeSubtask(subtask) }, for: .touchUpInside)

            let row = UIStackView(arrangedSubviews: [check, label, remove])
            row.axis = .horizontal
            row.alignment = .center
            row.spacing = Spacing.xxs
            subtasksStack.addArrangedSubview(row)
        }
    }

    /// Mutations upsert into the shared view model, so the sheet can re-render
    /// from that snapshot instead of refetching the whole list.
    private func syncFromViewModel() {
        if let fresh = viewModel.state.todos.first(where: { $0.id == todo.id }) {
            todo = fresh
            render()
        } else {
            dismiss(animated: true)
        }
    }

    // MARK: Actions

    private func changePriority(_ value: String) {
        Task {
            await viewModel.update(id: todo.id, body: UpdateTodoRequest(priority: value))
            syncFromViewModel()
        }
    }

    private func saveTagsTapped() {
        let tags = (tagsField.text ?? "")
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        Task {
            let saved = await viewModel.update(id: todo.id, body: UpdateTodoRequest(tags: tags))
            syncFromViewModel()
            guard saved else { return }
            tagsField.resignFirstResponder()
            showTagsSaved()
        }
    }

    /// Flashes the "已保存" receipt next to the save button, then fades it out.
    private func showTagsSaved() {
        tagsSavedGeneration += 1
        let generation = tagsSavedGeneration
        tagsSavedLabel.alpha = 1
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            guard let self, self.tagsSavedGeneration == generation else { return }
            UIView.animate(withDuration: 0.3) {
                self.tagsSavedLabel.alpha = 0
            }
        }
    }

    @objc private func dismissKeyboard() {
        view.endEditing(true)
    }

    private func addSubtaskTapped() {
        let title = (newSubtaskField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        newSubtaskField.text = ""
        Task {
            await viewModel.addSubtask(id: todo.id, title: title)
            syncFromViewModel()
        }
    }

    private func toggleSubtask(_ subtask: TodoSubtaskDto) {
        Task {
            await viewModel.toggleSubtask(id: todo.id, subtaskId: subtask.id, done: !subtask.done)
            syncFromViewModel()
        }
    }

    private func removeSubtask(_ subtask: TodoSubtaskDto) {
        Task {
            await viewModel.deleteSubtask(id: todo.id, subtaskId: subtask.id)
            syncFromViewModel()
        }
    }
}

extension TodoDetailViewController: UIGestureRecognizerDelegate {
    /// Only blank areas dismiss the keyboard; controls keep their own taps
    /// (tapping the tags field a second time must not blur it).
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        var candidate = touch.view
        while let view = candidate {
            if view is UIControl { return false }
            candidate = view.superview
        }
        return true
    }
}

extension TodoDetailViewController: UITextFieldDelegate {
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        if textField === newSubtaskField {
            addSubtaskTapped()
        }
        textField.resignFirstResponder()
        return true
    }

    func textFieldDidEndEditing(_ textField: UITextField) {
        guard textField === titleField else { return }
        let value = (textField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value != todo.title else {
            textField.text = todo.title
            return
        }
        Task {
            await viewModel.update(id: todo.id, body: UpdateTodoRequest(title: value))
            syncFromViewModel()
        }
    }
}

// MARK: - Tab hub

/// The 任务 tab: a segmented switch between the global todo list and the
/// current workspace's scheduled tasks. Both are first-class children so their
/// state survives tab switches.
final class TasksHubViewController: UIViewController {
    private let segmented = UISegmentedControl(items: ["待办", "定时任务"])
    private let container = UIView()
    private let todosController = TodosViewController()
    private let tasksController = TasksViewController()
    private var current: UIViewController?

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "任务"
        view.backgroundColor = Theme.Colors.background
        segmented.selectedSegmentIndex = 0
        segmented.addTarget(self, action: #selector(switchSection), for: .valueChanged)
        segmented.translatesAutoresizingMaskIntoConstraints = false
        container.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(segmented)
        view.addSubview(container)
        NSLayoutConstraint.activate([
            segmented.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            segmented.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            segmented.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            container.topAnchor.constraint(equalTo: segmented.bottomAnchor, constant: 8),
            container.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            container.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            container.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        show(todosController)
    }

    @objc private func switchSection() {
        show(segmented.selectedSegmentIndex == 1 ? tasksController : todosController)
    }

    private func show(_ controller: UIViewController) {
        guard controller !== current else { return }
        if let current {
            current.willMove(toParent: nil)
            current.view.removeFromSuperview()
            current.removeFromParent()
        }
        addChild(controller)
        controller.view.frame = container.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(controller.view)
        controller.didMove(toParent: self)
        current = controller
    }
}
