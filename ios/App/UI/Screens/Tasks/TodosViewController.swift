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

    func create(title: String, priority: String) async throws -> TodoDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.createTodo(
                CreateTodoRequest(title: title, priority: priority)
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
        do {
            upsert(try await repository.create(title: trimmed, priority: priority))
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

    func update(id: String, body: UpdateTodoRequest) async {
        do {
            upsert(try await repository.update(id: id, body: body))
        } catch {
            state.message = error.localizedDescription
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

// MARK: - List

final class TodosViewController: UIViewController {
    private let viewModel: TodosViewModel
    private let tableView = UITableView(frame: .zero, style: .plain)
    private let refreshControl = UIRefreshControl()
    private let newField = UITextField()
    private let priorityControl = UISegmentedControl(items: todoPriorityLabels)
    private let filterControl = UISegmentedControl(items: ["全部", "未完成", "已完成"])
    private var cancellables = Set<AnyCancellable>()
    private var visible: [TodoDto] = []

    init(viewModel: TodosViewModel = TodosViewModel()) {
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

        newField.placeholder = "添加一个待办…"
        newField.borderStyle = .roundedRect
        newField.returnKeyType = .done
        newField.delegate = self
        priorityControl.selectedSegmentIndex = 0
        filterControl.selectedSegmentIndex = 1
        filterControl.addTarget(self, action: #selector(rebuildVisible), for: .valueChanged)

        let addButton = UIButton(type: .system)
        addButton.setImage(UIImage(systemName: "plus"), for: .normal)
        addButton.addTarget(self, action: #selector(addTodo), for: .touchUpInside)

        let composer = UIStackView(arrangedSubviews: [newField, addButton])
        composer.axis = .horizontal
        composer.spacing = 8

        let top = UIStackView(arrangedSubviews: [filterControl, composer, priorityControl])
        top.axis = .vertical
        top.spacing = 8
        top.translatesAutoresizingMaskIntoConstraints = false

        tableView.dataSource = self
        tableView.delegate = self
        tableView.register(TodoCell.self, forCellReuseIdentifier: "todo")
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 64
        tableView.translatesAutoresizingMaskIntoConstraints = false
        refreshControl.addTarget(self, action: #selector(pullRefresh), for: .valueChanged)
        tableView.refreshControl = refreshControl

        view.addSubview(top)
        view.addSubview(tableView)
        NSLayoutConstraint.activate([
            top.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            top.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            top.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            tableView.topAnchor.constraint(equalTo: top.bottomAnchor, constant: 8),
            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            tableView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        viewModel.$state
            .receive(on: DispatchQueue.main)
            .sink { [weak self] state in
                guard let self else { return }
                self.rebuildVisible()
                if let message = state.message {
                    self.presentMessage(message)
                    self.viewModel.clearMessage()
                }
            }
            .store(in: &cancellables)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        Task { await viewModel.load(showLoading: true) }
    }

    @objc private func pullRefresh() {
        Task {
            await viewModel.load(showLoading: false)
            refreshControl.endRefreshing()
        }
    }

    @objc private func rebuildVisible() {
        let todos = viewModel.state.todos
        switch filterControl.selectedSegmentIndex {
        case 1: visible = todos.filter { $0.status == "open" }
        case 2: visible = todos.filter { $0.status == "done" }
        default: visible = todos
        }
        tableView.reloadData()
    }

    @objc private func addTodo() {
        let title = newField.text ?? ""
        let priority = todoPriorityValues[max(0, min(priorityControl.selectedSegmentIndex, 3))]
        newField.text = ""
        priorityControl.selectedSegmentIndex = 0
        Task { await viewModel.create(title: title, priority: priority) }
    }

    private func presentMessage(_ message: String) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "知道了", style: .default))
        present(alert, animated: true)
    }
}

extension TodosViewController: UITextFieldDelegate {
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        addTodo()
        return true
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

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        let todo = visible[indexPath.row]
        let detail = TodoDetailViewController(todo: todo, viewModel: viewModel)
        navigationController?.pushViewController(detail, animated: true)
    }
}

final class TodoCell: UITableViewCell {
    private let checkButton = UIButton(type: .system)
    private let titleLabel = UILabel()
    private let metaLabel = UILabel()
    var onToggle: (() -> Void)?

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .default

        checkButton.addTarget(self, action: #selector(toggle), for: .touchUpInside)
        titleLabel.font = Typography.body
        titleLabel.numberOfLines = 2
        metaLabel.font = Typography.caption
        metaLabel.textColor = Theme.Colors.textSecondary
        metaLabel.numberOfLines = 1

        let text = UIStackView(arrangedSubviews: [titleLabel, metaLabel])
        text.axis = .vertical
        text.spacing = 2
        let row = UIStackView(arrangedSubviews: [checkButton, text])
        row.axis = .horizontal
        row.spacing = 10
        row.alignment = .top
        row.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(row)
        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 10),
            row.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16),
            row.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
            row.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -10),
            checkButton.widthAnchor.constraint(equalToConstant: 24),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(todo: TodoDto, workspaceName: String) {
        let done = todo.status == "done"
        checkButton.setImage(
            UIImage(systemName: done ? "checkmark.circle.fill" : "circle"),
            for: .normal
        )
        checkButton.tintColor = done ? Theme.Colors.primary : Theme.Colors.textSecondary
        titleLabel.text = todo.title
        titleLabel.textColor = done ? Theme.Colors.textSecondary : Theme.Colors.textPrimary
        var meta: [String] = []
        if todo.priority != "none" { meta.append("优先级\(todoPriorityLabel(todo.priority))") }
        if let due = todo.dueAt { meta.append(todoDueLabel(due)) }
        if !todo.subtasks.isEmpty {
            meta.append("\(todo.subtasks.filter { $0.done }.count)/\(todo.subtasks.count)")
        }
        if !todo.tags.isEmpty { meta.append(todo.tags.map { "#\($0)" }.joined(separator: " ")) }
        meta.append("\(todo.source == "ai" ? "AI" : "我") · \(workspaceName)")
        metaLabel.text = meta.joined(separator: "  ")
    }

    @objc private func toggle() {
        onToggle?()
    }
}

// MARK: - Detail

final class TodoDetailViewController: UIViewController {
    private var todo: TodoDto
    private let viewModel: TodosViewModel
    private let titleField = UITextField()
    private let priorityControl = UISegmentedControl(items: todoPriorityLabels)
    private let tagsField = UITextField()
    private let metaLabel = UILabel()
    private let subtaskStack = UIStackView()
    private let newSubtaskField = UITextField()

    init(todo: TodoDto, viewModel: TodosViewModel) {
        self.todo = todo
        self.viewModel = viewModel
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "待办"
        view.backgroundColor = Theme.Colors.background

        titleField.text = todo.title
        titleField.borderStyle = .roundedRect
        titleField.returnKeyType = .done
        titleField.delegate = self

        priorityControl.selectedSegmentIndex = todoPriorityValues.firstIndex(of: todo.priority) ?? 0
        priorityControl.addTarget(self, action: #selector(changePriority), for: .valueChanged)

        tagsField.text = todo.tags.joined(separator: ", ")
        tagsField.borderStyle = .roundedRect
        tagsField.placeholder = "标签（逗号分隔）"
        let saveTags = UIButton(type: .system)
        saveTags.setTitle("保存标签", for: .normal)
        saveTags.addTarget(self, action: #selector(saveTagsTapped), for: .touchUpInside)
        let tagRow = UIStackView(arrangedSubviews: [tagsField, saveTags])
        tagRow.axis = .horizontal
        tagRow.spacing = 8

        metaLabel.font = Typography.caption
        metaLabel.textColor = Theme.Colors.textSecondary
        metaLabel.numberOfLines = 0

        subtaskStack.axis = .vertical
        subtaskStack.spacing = 6

        newSubtaskField.borderStyle = .roundedRect
        newSubtaskField.placeholder = "添加子任务…"
        let addSubtask = UIButton(type: .system)
        addSubtask.setImage(UIImage(systemName: "plus"), for: .normal)
        addSubtask.addTarget(self, action: #selector(addSubtaskTapped), for: .touchUpInside)
        let subtaskAddRow = UIStackView(arrangedSubviews: [newSubtaskField, addSubtask])
        subtaskAddRow.axis = .horizontal
        subtaskAddRow.spacing = 8

        let complete = UIButton(type: .system)
        complete.setTitle(todo.status == "done" ? "标为未完成" : "标记完成", for: .normal)
        complete.addTarget(self, action: #selector(toggleComplete), for: .touchUpInside)
        let delete = UIButton(type: .system)
        delete.setTitle("删除", for: .normal)
        delete.setTitleColor(Theme.Colors.error, for: .normal)
        delete.addTarget(self, action: #selector(deleteTapped), for: .touchUpInside)
        let actions = UIStackView(arrangedSubviews: [complete, delete])
        actions.axis = .horizontal
        actions.spacing = 16

        let stack = UIStackView(arrangedSubviews: [
            titleField, priorityControl, tagRow, metaLabel, subtaskStack, subtaskAddRow, actions,
        ])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
        ])

        render()
    }

    private func render() {
        priorityControl.selectedSegmentIndex = todoPriorityValues.firstIndex(of: todo.priority) ?? 0
        metaLabel.text = "\(todo.source == "ai" ? "AI 创建" : "手动创建") · \(viewModel.workspaceName(todo.workspaceId))"
        subtaskStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for subtask in todo.subtasks {
            let check = UIButton(type: .system)
            check.setImage(UIImage(systemName: subtask.done ? "checkmark.circle.fill" : "circle"), for: .normal)
            check.tag = 0
            check.addAction(
                UIAction { [weak self] _ in self?.toggleSubtask(subtask) },
                for: .touchUpInside
            )
            let label = UILabel()
            label.text = subtask.title
            label.font = Typography.body
            let remove = UIButton(type: .system)
            remove.setImage(UIImage(systemName: "xmark"), for: .normal)
            remove.addAction(UIAction { [weak self] _ in self?.removeSubtask(subtask) }, for: .touchUpInside)
            let row = UIStackView(arrangedSubviews: [check, label, remove])
            row.axis = .horizontal
            row.spacing = 8
            subtaskStack.addArrangedSubview(row)
        }
    }

    private func reload() {
        Task {
            await viewModel.load(showLoading: false)
            if let fresh = viewModel.state.todos.first(where: { $0.id == todo.id }) {
                todo = fresh
                render()
            }
        }
    }

    @objc private func changePriority() {
        let value = todoPriorityValues[max(0, min(priorityControl.selectedSegmentIndex, 3))]
        Task {
            await viewModel.update(id: todo.id, body: UpdateTodoRequest(priority: value))
            reload()
        }
    }

    @objc private func saveTagsTapped() {
        let tags = (tagsField.text ?? "")
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        Task {
            await viewModel.update(id: todo.id, body: UpdateTodoRequest(tags: tags))
            reload()
        }
    }

    @objc private func addSubtaskTapped() {
        let title = newSubtaskField.text ?? ""
        newSubtaskField.text = ""
        Task {
            await viewModel.addSubtask(id: todo.id, title: title)
            reload()
        }
    }

    private func toggleSubtask(_ subtask: TodoSubtaskDto) {
        Task {
            await viewModel.toggleSubtask(id: todo.id, subtaskId: subtask.id, done: !subtask.done)
            reload()
        }
    }

    private func removeSubtask(_ subtask: TodoSubtaskDto) {
        Task {
            await viewModel.deleteSubtask(id: todo.id, subtaskId: subtask.id)
            reload()
        }
    }

    @objc private func toggleComplete() {
        Task {
            await viewModel.setStatus(todo, done: todo.status != "done")
            reload()
        }
    }

    @objc private func deleteTapped() {
        let confirm = UIAlertController(title: "删除这条待办？", message: "此操作不可撤销。", preferredStyle: .alert)
        confirm.addAction(UIAlertAction(title: "取消", style: .cancel))
        confirm.addAction(UIAlertAction(title: "删除", style: .destructive) { [weak self] _ in
            guard let self else { return }
            Task {
                await self.viewModel.delete(id: self.todo.id)
                self.navigationController?.popViewController(animated: true)
            }
        })
        present(confirm, animated: true)
    }
}

extension TodoDetailViewController: UITextFieldDelegate {
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        let value = textField.text ?? ""
        Task {
            await viewModel.update(id: todo.id, body: UpdateTodoRequest(title: value))
            reload()
        }
        textField.resignFirstResponder()
        return true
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
