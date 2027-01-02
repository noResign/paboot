import Combine
import PabootProtocol
import UIKit

/// Session list for the selected workspace: root cwd flat, subdirectory cwds grouped.
final class SessionsViewController: UIViewController {
    private let viewModel: SessionListViewModel
    private var cancellables = Set<AnyCancellable>()

    init(viewModel: SessionListViewModel? = nil) {
        self.viewModel = viewModel ?? SessionListViewModel()
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private let tableView = UITableView(frame: .zero, style: .plain)
    private let refreshIndicatorContainer = UIView()
    private let refreshSpinner = UIActivityIndicatorView(style: .medium)
    private let refreshThreshold: CGFloat = 60
    private let refreshMaxHold: CGFloat = 96
    private let minimumRefreshDuration: TimeInterval = 0.35
    private var isRefreshing = false
    private let stateContainer = UIView()
    private let loadingSpinner = UIActivityIndicatorView(style: .medium)
    private let loadingLabel = UILabel()
    private lazy var loadingStack = UIStackView(arrangedSubviews: [loadingSpinner, loadingLabel])
    private var emptyStateView: EmptyStateView?

    private let titleLabel = UILabel()
    private let titleContainer = UIView()
    private var titleWidthConstraint: NSLayoutConstraint!
    private let newSessionButton = UIButton(type: .system)

    private static let moreItemPrefix = "__more__:"
    private var dataSource: UITableViewDiffableDataSource<String, String>!
    private var sections: [SessionSectionModel] = []
    private var currentModel = SessionListModel()
    private var currentSectionPrefs = SessionSectionPrefs()
    private var sessionsByID: [String: SessionDto] = [:]
    private var visibleCountBySection: [String: Int] = [:]
    /// Delegated child sessions and task sections start expanded; directory/cabinet sections start collapsed.
    private var expandedSections: Set<String> = ["delegated", "tasks"]
    private var lastWorkspaceID: String?
    private lazy var workspaceButtonItem: UIBarButtonItem = {
        let item = UIBarButtonItem(
            image: UIImage(systemName: "folder"),
            style: .plain,
            target: self,
            action: #selector(openWorkspaceSwitcher)
        )
        item.accessibilityLabel = "切换工作区"
        return item
    }()
    private var hasLoaded = false
    private var hasRenderedOnce = false
    private let botsStripView = DirectBotsStripView()
    private var botsCollapsed = false
    private var lastBotsSignature = ""

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.Colors.background

        configureNavigationTitle()
        configureTable()
        configureRefreshIndicator()
        configureStateContainer()
        configureNewSessionButton()
        configureDataSource()
        bind()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)

        if hasLoaded {
            Task { await viewModel.load(showLoading: false) }
        } else {
            hasLoaded = true
            Task { await viewModel.load(showLoading: true) }
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // Install after the transition so a pop does not draw both the pushed
        // screen's title and ours in the same place.
        installNavigationTitle()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        // The navigation bar is shared with pushed chats; never leave our labels
        // on top of another screen's title.
        titleContainer.removeFromSuperview()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // A long workspace name must not widen the title into the trailing bar
        // button's space. Recalculate for rotation and split-screen resizing.
        let width = min(360, max(100, view.bounds.width - 140))
        if titleWidthConstraint.constant != width {
            titleWidthConstraint.constant = width
        }
        // Re-fit the Bots tableHeaderView on rotation / split-screen resize.
        if tableView.tableHeaderView === botsStripView,
           view.bounds.width > 0,
           abs(botsStripView.frame.width - view.bounds.width) > 0.5 {
            botsStripView.frame.size.width = view.bounds.width
            tableView.tableHeaderView = botsStripView
        }
    }

    private func configureNavigationTitle() {
        titleLabel.text = "会话"
        titleLabel.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.textAlignment = .center
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.numberOfLines = 1

        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleContainer.translatesAutoresizingMaskIntoConstraints = false
        // Purely decorative: taps must reach the navigation bar.
        titleContainer.isUserInteractionEnabled = false
        titleContainer.addSubview(titleLabel)
        titleWidthConstraint = titleContainer.widthAnchor.constraint(equalToConstant: 240)
        NSLayoutConstraint.activate([
            titleWidthConstraint,
            titleLabel.topAnchor.constraint(equalTo: titleContainer.topAnchor),
            titleLabel.bottomAnchor.constraint(equalTo: titleContainer.bottomAnchor),
            titleLabel.leadingAnchor.constraint(equalTo: titleContainer.leadingAnchor),
            titleLabel.trailingAnchor.constraint(equalTo: titleContainer.trailingAnchor),
        ])
    }

    /// `UINavigationBar` centers a `titleView` inside the space left by its bar
    /// button items, so asymmetric items pull the title off-center. Pin the
    /// title to the bar itself instead; the bounded width keeps it clear of the
    /// trailing bar button.
    private func installNavigationTitle() {
        guard let bar = navigationController?.navigationBar,
              titleContainer.superview !== bar else { return }
        bar.addSubview(titleContainer)
        let widthCap = titleContainer.widthAnchor.constraint(
            lessThanOrEqualTo: bar.widthAnchor,
            constant: -140
        )
        // The exact width comes from `titleWidthConstraint`; this is a guard.
        widthCap.priority = .defaultHigh
        NSLayoutConstraint.activate([
            titleContainer.centerXAnchor.constraint(equalTo: bar.safeAreaLayoutGuide.centerXAnchor),
            titleContainer.centerYAnchor.constraint(equalTo: bar.safeAreaLayoutGuide.centerYAnchor),
            widthCap,
        ])
    }

    private func configureTable() {
        tableView.translatesAutoresizingMaskIntoConstraints = false
        tableView.backgroundColor = Theme.Colors.background
        tableView.register(SessionCell.self, forCellReuseIdentifier: SessionCell.reuseIdentifier)
        tableView.register(
            SessionLoadMoreCell.self,
            forCellReuseIdentifier: SessionLoadMoreCell.reuseIdentifier
        )
        tableView.register(
            SessionSectionHeader.self,
            forHeaderFooterViewReuseIdentifier: SessionSectionHeader.reuseIdentifier
        )
        tableView.delegate = self
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 96
        tableView.separatorStyle = .none
        tableView.sectionHeaderTopPadding = 0
        tableView.sectionFooterHeight = .leastNonzeroMagnitude
        tableView.estimatedSectionFooterHeight = 0
        // Cards have 6pt vertical insets: add 2pt above for an 8pt top gap,
        // and 10pt below for 16pt of bottom padding.
        tableView.tableHeaderView = UIView(frame: CGRect(x: 0, y: 0, width: 0, height: 2))
        tableView.tableFooterView = UIView(frame: CGRect(x: 0, y: 0, width: 0, height: 10))
        tableView.alwaysBounceVertical = true

        botsStripView.onToggleCollapse = { [weak self] in
            guard let self else { return }
            self.botsCollapsed.toggle()
            self.updateBotsHeader(self.viewModel.state)
        }
        botsStripView.onSelectBot = { [weak self] bot in
            guard let self else { return }
            Task {
                guard let session = await self.viewModel.openDirectBot(bot) else { return }
                let viewModel = ChatViewModel(
                    sessionId: session.id,
                    workspaceId: session.workspaceId,
                    runtime: session.runtime,
                    permissionMode: session.permissionMode,
                    title: bot.name
                )
                let chat = ChatViewController(viewModel: viewModel)
                self.navigationController?.pushViewController(chat, animated: true)
            }
        }

        view.addSubview(tableView)
        NSLayoutConstraint.activate([
            tableView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            // Extend beneath the transparent tab bar; automatic safe-area insets keep
            // the last item reachable above its buttons when scrolling to the bottom.
            tableView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
    }

    private func configureRefreshIndicator() {
        refreshIndicatorContainer.translatesAutoresizingMaskIntoConstraints = false
        refreshIndicatorContainer.isHidden = true
        refreshIndicatorContainer.isUserInteractionEnabled = false

        refreshSpinner.translatesAutoresizingMaskIntoConstraints = false
        refreshSpinner.color = Theme.Colors.textSecondary
        refreshIndicatorContainer.addSubview(refreshSpinner)
        view.addSubview(refreshIndicatorContainer)

        NSLayoutConstraint.activate([
            refreshIndicatorContainer.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            refreshIndicatorContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            refreshIndicatorContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            refreshIndicatorContainer.heightAnchor.constraint(equalToConstant: 48),

            refreshSpinner.centerXAnchor.constraint(equalTo: refreshIndicatorContainer.centerXAnchor),
            refreshSpinner.centerYAnchor.constraint(equalTo: refreshIndicatorContainer.centerYAnchor),
        ])
    }

    private func configureStateContainer() {
        stateContainer.translatesAutoresizingMaskIntoConstraints = false
        stateContainer.isHidden = true
        view.addSubview(stateContainer)

        loadingLabel.text = "正在加载会话…"
        loadingLabel.font = Typography.body
        loadingLabel.textColor = Theme.Colors.textSecondary
        loadingStack.axis = .vertical
        loadingStack.alignment = .center
        loadingStack.spacing = Spacing.sm
        loadingStack.translatesAutoresizingMaskIntoConstraints = false
        loadingStack.isHidden = true
        stateContainer.addSubview(loadingStack)

        NSLayoutConstraint.activate([
            stateContainer.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            stateContainer.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            stateContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            stateContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            loadingStack.centerXAnchor.constraint(equalTo: stateContainer.centerXAnchor),
            loadingStack.centerYAnchor.constraint(equalTo: stateContainer.centerYAnchor),
        ])
    }

    private func configureNewSessionButton() {
        var configuration = UIButton.Configuration.filled()
        configuration.image = UIImage(
            systemName: "plus",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .semibold)
        )
        configuration.baseBackgroundColor = Theme.Colors.primarySubtle
        configuration.baseForegroundColor = Theme.Colors.primaryDeep
        configuration.cornerStyle = .capsule

        newSessionButton.configuration = configuration
        newSessionButton.translatesAutoresizingMaskIntoConstraints = false
        newSessionButton.layer.shadowColor = UIColor.black.cgColor
        newSessionButton.layer.shadowOpacity = 0.18
        newSessionButton.layer.shadowRadius = 8
        newSessionButton.layer.shadowOffset = CGSize(width: 0, height: 4)
        newSessionButton.accessibilityLabel = "新建会话"
        newSessionButton.addAction(
            UIAction { [weak self] _ in self?.presentNewSession() },
            for: .touchUpInside
        )

        view.addSubview(newSessionButton)
        NSLayoutConstraint.activate([
            newSessionButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.lg),
            newSessionButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -Spacing.lg),
            newSessionButton.widthAnchor.constraint(equalToConstant: 56),
            newSessionButton.heightAnchor.constraint(equalToConstant: 56),
        ])
    }

    private func presentNewSession() {
        let sheet = NewSessionViewController()
        sheet.onStart = { [weak self] workspace, agent, mode in
            guard let self else { return }
            self.dismiss(animated: true) {
                WorkspaceSelection.shared.select(id: workspace.id, path: workspace.path)
                let viewModel = ChatViewModel(
                    sessionId: nil,
                    workspaceId: workspace.id,
                    runtime: agent.id,
                    permissionMode: mode
                )
                let chat = ChatViewController(viewModel: viewModel)
                self.navigationController?.pushViewController(chat, animated: true)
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

    private func configureDataSource() {
        dataSource = UITableViewDiffableDataSource<String, String>(
            tableView: tableView
        ) { [weak self] tableView, indexPath, id in
            if id.hasPrefix(Self.moreItemPrefix) {
                let cell = tableView.dequeueReusableCell(
                    withIdentifier: SessionLoadMoreCell.reuseIdentifier,
                    for: indexPath
                ) as! SessionLoadMoreCell
                return cell
            }
            let cell = tableView.dequeueReusableCell(
                withIdentifier: SessionCell.reuseIdentifier,
                for: indexPath
            ) as! SessionCell
            if let session = self?.sessionsByID[id] {
                cell.configure(with: session)
            }
            return cell
        }
        dataSource.defaultRowAnimation = .fade
    }

    private func bind() {
        viewModel.$state
            .sink { [weak self] state in
                self?.render(state)
            }
            .store(in: &cancellables)
    }

    private func render(_ state: SessionListViewModel.State) {
        if lastWorkspaceID != state.selectedWorkspaceID {
            lastWorkspaceID = state.selectedWorkspaceID
            expandedSections = ["delegated", "tasks"]
            visibleCountBySection = [:]
            tableView.setContentOffset(
                CGPoint(x: 0, y: -tableView.adjustedContentInset.top),
                animated: false
            )
        }

        let selectedWorkspace = state.workspaces.first(where: { $0.id == state.selectedWorkspaceID })
        let workspaceTitle: String
        if let workspace = selectedWorkspace {
            if workspace.isPersonalSpace {
                workspaceTitle = workspace.name.isEmpty ? "个人空间" : workspace.name
            } else {
                workspaceTitle = workspace.name.isEmpty ? "工作区" : workspace.name
            }
        } else {
            workspaceTitle = "会话"
        }
        titleLabel.text = workspaceTitle
        workspaceButtonItem.accessibilityValue = workspaceTitle
        updateWorkspaceSwitcher(state)

        updateBotsHeader(state)

        if state.model.isEmpty && state.bots.isEmpty {
            tableView.isHidden = true
            stateContainer.isHidden = false

            if state.isLoading {
                showLoading()
            } else if let error = state.loadError {
                showEmpty(
                    symbolName: "exclamationmark.triangle",
                    title: state.requiresReconnect ? "连接已失效" : "加载失败",
                    message: error,
                    actionTitle: state.requiresReconnect ? "重新连接" : "重试",
                    action: { [weak self] in
                        guard let self else { return }
                        if state.requiresReconnect {
                            AppRouter.shared.showConnect()
                        } else {
                            Task { await self.viewModel.load(showLoading: true) }
                        }
                    }
                )
            } else {
                showEmpty(
                    symbolName: "bubble.left.and.bubble.right",
                    title: "还没有会话",
                    message: "在电脑上新建会话后，这里会显示出来",
                    actionTitle: nil,
                    action: nil
                )
            }
        } else {
            loadingSpinner.stopAnimating()
            stateContainer.isHidden = true
            tableView.isHidden = false
            let prefsChanged = currentSectionPrefs != state.sectionPrefs
            currentSectionPrefs = state.sectionPrefs
            apply(model: state.model)
            if prefsChanged {
                tableView.reloadData()
            }
            if state.model.isEmpty {
                let emptyLabel = UILabel(frame: CGRect(x: 0, y: 0, width: view.bounds.width, height: 120))
                emptyLabel.text = "还没有普通会话，点右下角 + 新建"
                emptyLabel.font = Typography.body
                emptyLabel.textColor = Theme.Colors.textSecondary
                emptyLabel.textAlignment = .center
                tableView.tableFooterView = emptyLabel
            } else {
                tableView.tableFooterView = UIView(frame: CGRect(x: 0, y: 0, width: 0, height: 10))
            }
        }

        if let actionError = state.actionError {
            viewModel.consumeActionError()
            presentAlert(title: "操作失败", message: actionError)
        }
    }

    private func updateBotsHeader(_ state: SessionListViewModel.State) {
        let signature = "\(botsCollapsed ? "1" : "0")|" + state.bots.map { bot in
            let running = state.directSessionsByAgent[bot.id]?.running == true ? "1" : "0"
            let opening = state.openingBotId == bot.id ? "1" : "0"
            let available = bot.available ? "1" : "0"
            let role = bot.systemRole ?? ""
            return "\(bot.id):\(bot.name):\(running):\(opening):\(available):\(role)"
        }.joined(separator: "|")

        guard signature != lastBotsSignature else { return }
        lastBotsSignature = signature

        if state.bots.isEmpty {
            tableView.tableHeaderView = UIView(frame: CGRect(x: 0, y: 0, width: 0, height: 2))
            return
        }
        botsStripView.configure(
            bots: state.bots,
            directSessionsByAgent: state.directSessionsByAgent,
            openingBotId: state.openingBotId,
            collapsed: botsCollapsed
        )
        let width = max(view.bounds.width, 320)
        botsStripView.frame = CGRect(
            x: 0,
            y: 0,
            width: width,
            height: DirectBotsStripView.preferredHeight(collapsed: botsCollapsed)
        )
        tableView.tableHeaderView = botsStripView
    }

    private func buildSections(_ model: SessionListModel) -> [SessionSectionModel] {
        var result: [SessionSectionModel] = []

        let visibleRoot = SessionGrouping.filterVisibleGroup(model.rootSessions)
        if !visibleRoot.isEmpty {
            result.append(
                SessionSectionModel(
                    id: "root",
                    title: "会话",
                    sessions: visibleRoot,
                    collapsible: false,
                    iconName: nil,
                    isExpanded: true,
                    showsSectionFilter: false
                )
            )
        }

        let visibleDelegated = SessionGrouping.filterVisibleGroup(model.delegatedSessions)
        if !visibleDelegated.isEmpty {
            let id = "delegated"
            result.append(
                SessionSectionModel(
                    id: id,
                    title: "子会话",
                    sessions: visibleDelegated,
                    collapsible: true,
                    iconName: "arrow.turn.down.right",
                    isExpanded: expandedSections.contains(id),
                    showsSectionFilter: false
                )
            )
        }

        let visibleCabinet = SessionGrouping.filterVisibleGroup(model.cabinetSessions)
        if !visibleCabinet.isEmpty {
            let id = "cabinet"
            result.append(
                SessionSectionModel(
                    id: id,
                    title: "内阁会议",
                    sessions: visibleCabinet,
                    collapsible: true,
                    iconName: "person.3",
                    isExpanded: expandedSections.contains(id),
                    showsSectionFilter: false
                )
            )
        }

        for group in model.subGroups {
            let visibleGroup = SessionGrouping.filterVisibleGroup(group.sessions)
            guard !visibleGroup.isEmpty else { continue }
            let id = "cwd:\(group.cwd)"
            result.append(
                SessionSectionModel(
                    id: id,
                    title: group.title,
                    sessions: visibleGroup,
                    collapsible: true,
                    iconName: "folder",
                    isExpanded: expandedSections.contains(id),
                    showsSectionFilter: false
                )
            )
        }

        if !model.taskSessions.isEmpty {
            let id = "tasks"
            result.append(
                SessionSectionModel(
                    id: id,
                    title: "定时任务",
                    sessions: model.taskSessions,
                    collapsible: true,
                    iconName: "calendar.badge.clock",
                    isExpanded: expandedSections.contains(id),
                    showsSectionFilter: false
                )
            )
        }

        // Attach the section filter to the first rendered section header so it
        // remains reachable even when rootSessions is empty without showing a "会话 0" row.
        if !result.isEmpty {
            result[0].showsSectionFilter = true
        }

        return result
    }

    private func makeSectionFilterMenu() -> UIMenu {
        let prefs = currentSectionPrefs
        let sessionsItem = UIAction(
            title: "会话",
            attributes: [.disabled],
            state: .on
        ) { _ in }
        let cabinetItem = UIAction(
            title: "内阁会议",
            state: prefs.cabinet ? .on : .off
        ) { [weak self] _ in
            self?.viewModel.toggleSection(\.cabinet)
        }
        let tasksItem = UIAction(
            title: "定时任务",
            state: prefs.tasks ? .on : .off
        ) { [weak self] _ in
            self?.viewModel.toggleSection(\.tasks)
        }
        return UIMenu(children: [sessionsItem, cabinetItem, tasksItem])
    }

    private func apply(model: SessionListModel, animated: Bool = true) {
        currentModel = model
        sections = buildSections(model)
        sessionsByID = Dictionary(
            sections.flatMap { $0.sessions }.map { ($0.id, $0) },
            uniquingKeysWith: { first, _ in first }
        )

        var snapshot = NSDiffableDataSourceSnapshot<String, String>()
        for section in sections {
            snapshot.appendSections([section.id])
            if section.isExpanded {
                let limit = visibleCountBySection[section.id] ?? SessionGrouping.pageSize
                let shown = Array(section.sessions.prefix(limit))
                var itemIDs = shown.map(\.id)
                if section.sessions.count > shown.count {
                    itemIDs.append(Self.moreItemPrefix + section.id)
                }
                snapshot.appendItems(itemIDs, toSection: section.id)
            }
        }
        // Stable IDs describe identity, not content. A refresh can change running,
        // title, runtime or timestamps without inserting/removing any sessions.
        let existingIDs = Set(dataSource.snapshot().itemIdentifiers)
        snapshot.reconfigureItems(snapshot.itemIdentifiers.filter { existingIDs.contains($0) })
        dataSource.apply(snapshot, animatingDifferences: animated && hasRenderedOnce)
        hasRenderedOnce = true
    }

    private func toggleSection(_ id: String) {
        if expandedSections.contains(id) {
            expandedSections.remove(id)
        } else {
            expandedSections.insert(id)
        }
        apply(model: currentModel, animated: false)
        // The diffable data source does not reload header views for a pure expand/collapse;
        // reload so the chevron and sticky header reflect the new state.
        tableView.reloadData()
    }

    private func updateWorkspaceSwitcher(_ state: SessionListViewModel.State) {
        let shown = state.workspaces.filter { $0.enabled }
        guard !shown.isEmpty else {
            navigationItem.rightBarButtonItem = nil
            return
        }
        navigationItem.rightBarButtonItem = workspaceButtonItem
    }

    @objc private func openWorkspaceSwitcher() {
        let state = viewModel.state
        let shown = state.workspaces.filter { $0.enabled }
        guard !shown.isEmpty else { return }

        let switcher = WorkspaceSwitcherViewController(
            workspaces: shown,
            selectedWorkspaceId: state.selectedWorkspaceID
        )
        switcher.onSelect = { [weak self] workspace in
            guard let self else { return }
            let alreadySelected = workspace.id == self.viewModel.state.selectedWorkspaceID
            self.dismiss(animated: true) {
                guard !alreadySelected else { return }
                Task { await self.viewModel.selectWorkspace(workspace) }
            }
        }
        switcher.onOpenOverview = { [weak self] workspace in
            guard let self else { return }
            self.dismiss(animated: true) {
                self.presentWorkspaceOverview(workspace: workspace)
            }
        }
        switcher.onDismiss = { [weak self] in
            self?.dismiss(animated: true)
        }
        // The switcher presents itself as an edge-to-edge custom bottom sheet;
        // only the content height has to be handed over here.
        switcher.loadViewIfNeeded()
        switcher.preferredContentSize = CGSize(
            width: 0,
            height: switcher.fittedHeight(
                forWidth: view.bounds.width,
                bottomInset: view.safeAreaInsets.bottom
            )
        )
        present(switcher, animated: true)
    }

    /// The overview is read-only: dirs are added/removed from workspace management
    /// (settings) or on desktop, never here. It is a normal pushed page, not a
    /// sheet, so knowledge opens as another full page on top of it.
    private func presentWorkspaceOverview(workspace explicitWorkspace: WorkspaceDto? = nil) {
        let state = viewModel.state
        guard let workspace = explicitWorkspace
            ?? state.workspaces.first(where: { $0.id == state.selectedWorkspaceID }) else {
            return
        }
        let overview = WorkspaceOverviewViewController(
            workspace: workspace,
            // `nil` while the list is loading or failed: the overview must not
            // present「0 个会话」as fact.
            sessions: state.loadError == nil && !state.isLoading ? state.model.allSessions : nil
        )
        navigationController?.pushViewController(overview, animated: true)
    }

    private func showLoading() {
        emptyStateView?.removeFromSuperview()
        emptyStateView = nil
        loadingStack.isHidden = false
        loadingSpinner.startAnimating()
    }

    private func showEmpty(
        symbolName: String,
        title: String,
        message: String?,
        actionTitle: String?,
        action: (() -> Void)?
    ) {
        loadingSpinner.stopAnimating()
        loadingStack.isHidden = true
        emptyStateView?.removeFromSuperview()

        let empty = EmptyStateView(
            symbolName: symbolName,
            title: title,
            message: message,
            actionTitle: actionTitle,
            onAction: action
        )
        empty.translatesAutoresizingMaskIntoConstraints = false
        stateContainer.addSubview(empty)
        NSLayoutConstraint.activate([
            empty.topAnchor.constraint(equalTo: stateContainer.topAnchor),
            empty.bottomAnchor.constraint(equalTo: stateContainer.bottomAnchor),
            empty.leadingAnchor.constraint(equalTo: stateContainer.leadingAnchor),
            empty.trailingAnchor.constraint(equalTo: stateContainer.trailingAnchor),
        ])
        emptyStateView = empty
    }

    /// Keeps the page pulled down for the whole request, instead of letting the system
    /// refresh control snap back on release.
    private func beginRefresh(hold: CGFloat) {
        guard !isRefreshing else { return }
        isRefreshing = true

        refreshIndicatorContainer.isHidden = false
        refreshSpinner.alpha = 1
        refreshSpinner.startAnimating()

        tableView.contentInset.top = hold
        tableView.setContentOffset(CGPoint(x: 0, y: -hold), animated: true)

        Task {
            let started = Date()
            await viewModel.load(showLoading: false)

            let elapsed = Date().timeIntervalSince(started)
            if elapsed < minimumRefreshDuration {
                let remaining = UInt64((minimumRefreshDuration - elapsed) * 1_000_000_000)
                try? await Task.sleep(nanoseconds: remaining)
            }

            endRefresh()
        }
    }

    private func endRefresh() {
        guard isRefreshing else { return }
        isRefreshing = false

        refreshSpinner.stopAnimating()
        tableView.contentInset.top = 0
        tableView.setContentOffset(
            CGPoint(x: 0, y: -tableView.adjustedContentInset.top),
            animated: true
        )
        refreshIndicatorContainer.isHidden = true
    }

    private func presentRename(for session: SessionDto) {
        let alert = UIAlertController(title: "重命名会话", message: nil, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = session.title
            field.placeholder = "会话名称"
            field.clearButtonMode = .whileEditing
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "保存", style: .default) { [weak self] _ in
            let title = alert.textFields?.first?.text ?? ""
            Task { await self?.viewModel.rename(id: session.id, title: title) }
        })
        present(alert, animated: true)
    }

    private func confirmDelete(_ session: SessionDto) {
        let name = session.title.flatMap { $0.isEmpty ? nil : $0 } ?? "未命名会话"
        let alert = UIAlertController(
            title: "删除会话？",
            message: "「\(name)」及其运行记录会被删除。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "删除", style: .destructive) { [weak self] _ in
            Task { await self?.viewModel.delete(id: session.id) }
        })
        present(alert, animated: true)
    }

    private func presentAlert(title: String, message: String) {
        guard presentedViewController == nil else { return }
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }
}

extension SessionsViewController: UITableViewDelegate {
    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)

        guard let id = dataSource.itemIdentifier(for: indexPath) else {
            return
        }
        if id.hasPrefix(Self.moreItemPrefix) {
            let sectionID = String(id.dropFirst(Self.moreItemPrefix.count))
            let current = visibleCountBySection[sectionID] ?? SessionGrouping.pageSize
            visibleCountBySection[sectionID] = current + SessionGrouping.loadMoreStep
            apply(model: currentModel, animated: true)
            return
        }
        guard let session = sessionsByID[id] else {
            return
        }

        let viewModel = ChatViewModel(
            sessionId: session.id,
            runtime: session.runtime,
            title: session.title
        )
        let chat = ChatViewController(viewModel: viewModel)
        navigationController?.pushViewController(chat, animated: true)
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard scrollView === tableView, !isRefreshing, scrollView.isDragging else { return }

        let pull = -(scrollView.contentOffset.y + scrollView.adjustedContentInset.top)
        guard pull > 0 else {
            refreshIndicatorContainer.isHidden = true
            refreshSpinner.stopAnimating()
            return
        }

        refreshIndicatorContainer.isHidden = false
        let progress = min(max(pull / refreshThreshold, 0), 1)
        refreshSpinner.alpha = progress
        if progress >= 1 {
            refreshSpinner.startAnimating()
        } else {
            refreshSpinner.stopAnimating()
        }
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        guard scrollView === tableView, !isRefreshing else { return }

        let pull = -(scrollView.contentOffset.y + scrollView.adjustedContentInset.top)
        guard pull >= refreshThreshold else {
            refreshIndicatorContainer.isHidden = true
            refreshSpinner.stopAnimating()
            return
        }

        beginRefresh(hold: min(pull, refreshMaxHold))
    }

    func tableView(_ tableView: UITableView, viewForHeaderInSection section: Int) -> UIView? {
        guard section < sections.count, let title = sections[section].title else {
            return nil
        }
        let model = sections[section]

        let header = tableView.dequeueReusableHeaderFooterView(
            withIdentifier: SessionSectionHeader.reuseIdentifier
        ) as! SessionSectionHeader
        header.configure(
            title: title,
            expanded: model.isExpanded,
            collapsible: model.collapsible,
            iconName: model.iconName,
            trailingMenu: model.showsSectionFilter ? makeSectionFilterMenu() : nil
        )
        header.onTap = { [weak self] in
            self?.toggleSection(model.id)
        }
        return header
    }

    func tableView(_ tableView: UITableView, heightForHeaderInSection section: Int) -> CGFloat {
        guard section < sections.count, sections[section].title != nil else { return .leastNonzeroMagnitude }
        return 40
    }

    func tableView(
        _ tableView: UITableView,
        trailingSwipeActionsConfigurationForRowAt indexPath: IndexPath
    ) -> UISwipeActionsConfiguration? {
        guard let id = dataSource.itemIdentifier(for: indexPath),
              !id.hasPrefix(Self.moreItemPrefix),
              let session = sessionsByID[id] else {
            return nil
        }

        let delete = UIContextualAction(style: .destructive, title: "删除") { [weak self] _, _, completion in
            self?.confirmDelete(session)
            completion(true)
        }
        let rename = UIContextualAction(style: .normal, title: "重命名") { [weak self] _, _, completion in
            self?.presentRename(for: session)
            completion(true)
        }
        rename.backgroundColor = Theme.Colors.primary

        let configuration = UISwipeActionsConfiguration(actions: [delete, rename])
        configuration.performsFirstActionWithFullSwipe = false
        return configuration
    }
}
