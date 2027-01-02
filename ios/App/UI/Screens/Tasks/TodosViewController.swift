import Combine
import PabootProtocol
import UIKit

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
    init(viewModel: TodosViewModel? = nil) {
        self.viewModel = viewModel ?? TodosViewModel()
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

