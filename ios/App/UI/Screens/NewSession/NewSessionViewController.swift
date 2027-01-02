import Combine
import PabootProtocol
import UIKit

/// Sheet for starting a new conversation. The daemon creates the session on the first
/// turn request, so this only chooses workspace / runtime / permission mode.
final class NewSessionViewController: UIViewController {
    var onStart: ((WorkspaceDto, AgentDto, String) -> Void)?

    private let viewModel: NewSessionViewModel
    private var cancellables = Set<AnyCancellable>()

    private let workspaceButton = UIButton(type: .system)
    private let workspaceHintLabel = UILabel()
    private let agentButton = UIButton(type: .system)
    private let permissionControl = UISegmentedControl(items: [])
    private let startButton = UIButton(type: .system)
    private let errorLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)

    private var renderedPermissionModes: [String] = []

    init(viewModel: NewSessionViewModel? = nil) {
        self.viewModel = viewModel ?? NewSessionViewModel()
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()

        title = "新建会话"
        view.backgroundColor = Theme.Colors.background
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "取消",
            style: .plain,
            target: self,
            action: #selector(cancel)
        )

        configureViews()
        configureLayout()
        bind()
        viewModel.load()
    }

    private func configureViews() {
        stylePicker(workspaceButton, placeholder: "工作区")
        stylePicker(agentButton, placeholder: "选择 Agent")
        // The workspace comes from the current selection; it is not switchable
        // from this sheet (s0_plan §4), so the button is a read-only display.
        workspaceButton.isUserInteractionEnabled = false
        agentButton.showsMenuAsPrimaryAction = true
        agentButton.menu = UIMenu(
            children: [UIAction(title: "加载中…", attributes: .disabled) { _ in }]
        )

        workspaceHintLabel.font = Typography.caption
        workspaceHintLabel.textColor = Theme.Colors.textSecondary
        workspaceHintLabel.numberOfLines = 0
        workspaceHintLabel.isHidden = true

        permissionControl.addTarget(self, action: #selector(permissionChanged), for: .valueChanged)

        startButton.setTitle("开始会话", for: .normal)
        startButton.titleLabel?.font = Typography.cardTitle
        startButton.setTitleColor(Theme.Colors.onPrimary, for: .normal)
        startButton.backgroundColor = Theme.Colors.primary
        startButton.layer.cornerRadius = Radius.card
        startButton.heightAnchor.constraint(equalToConstant: Layout.minTouchTarget).isActive = true
        startButton.addAction(
            UIAction { [weak self] _ in self?.start() },
            for: .touchUpInside
        )

        errorLabel.font = Typography.caption
        errorLabel.textColor = Theme.Colors.error
        errorLabel.numberOfLines = 0
        errorLabel.isHidden = true

        spinner.color = Theme.Colors.textSecondary
    }

    private func configureLayout() {
        let fields = UIStackView(arrangedSubviews: [
            fieldLabel("工作区"),
            workspaceButton,
            workspaceHintLabel,
            fieldLabel("Agent"),
            agentButton,
            fieldLabel("权限模式"),
            permissionControl,
            startButton,
            errorLabel,
        ])
        fields.axis = .vertical
        fields.spacing = Spacing.sm
        fields.setCustomSpacing(Spacing.md, after: workspaceButton)
        fields.setCustomSpacing(Spacing.md, after: agentButton)

        let scrollView = UIScrollView()
        scrollView.alwaysBounceVertical = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        fields.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(fields)
        view.addSubview(scrollView)
        view.addSubview(spinner)
        spinner.translatesAutoresizingMaskIntoConstraints = false

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            fields.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.lg),
            fields.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -Spacing.lg),
            fields.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.lg),
            fields.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.lg),
            fields.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -Spacing.lg * 2),

            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
    }

    private func bind() {
        viewModel.$state
            .receive(on: RunLoop.main)
            .sink { [weak self] state in
                self?.render(state)
            }
            .store(in: &cancellables)
    }

    private func render(_ state: NewSessionViewModel.State) {
        if state.isLoading {
            spinner.startAnimating()
        } else {
            spinner.stopAnimating()
        }

        errorLabel.text = state.error
        errorLabel.isHidden = state.error == nil

        if let workspace = state.selectedWorkspace {
            workspaceButton.setTitle(workspace.displayName, for: .normal)
            workspaceButton.setTitleColor(Theme.Colors.textPrimary, for: .normal)
            if let visiblePath = workspace.displayPath {
                workspaceHintLabel.text = "主目录：\(visiblePath)。其他目录会自动作为附加目录。"
                workspaceHintLabel.isHidden = false
            } else {
                workspaceHintLabel.isHidden = true
            }
        }

        if let agent = state.selectedAgent {
            let identity = RuntimeIdentity.resolve(id: agent.id, fallbackName: agent.name)
            agentButton.setTitle(identity.displayName, for: .normal)
            agentButton.setTitleColor(Theme.Colors.textPrimary, for: .normal)
        }
        agentButton.menu = makeAgentMenu(agents: state.agents, selected: state.selectedAgent)

        let modes = state.permissionOptions.map(\.mode)
        if modes != renderedPermissionModes {
            renderedPermissionModes = modes
            permissionControl.removeAllSegments()
            for (index, option) in state.permissionOptions.enumerated() {
                permissionControl.insertSegment(withTitle: option.title, at: index, animated: false)
            }
        }
        if let index = state.permissionOptions.firstIndex(where: { $0.mode == state.selectedPermissionMode }) {
            permissionControl.selectedSegmentIndex = index
        } else {
            permissionControl.selectedSegmentIndex = UISegmentedControl.noSegment
        }

        startButton.isEnabled = state.selectedWorkspace != nil && state.selectedAgent != nil
        startButton.alpha = startButton.isEnabled ? 1 : 0.5
    }

    private func fieldLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textSecondary
        return label
    }

    private func stylePicker(_ button: UIButton, placeholder: String) {
        button.setTitle(placeholder, for: .normal)
        button.setTitleColor(Theme.Colors.textMuted, for: .normal)
        button.titleLabel?.font = Typography.body
        button.titleLabel?.lineBreakMode = .byTruncatingMiddle
        button.contentHorizontalAlignment = .leading
        button.backgroundColor = Theme.Colors.surface
        button.layer.cornerRadius = Radius.card
        button.contentEdgeInsets = UIEdgeInsets(
            top: Spacing.sm,
            left: Spacing.sm,
            bottom: Spacing.sm,
            right: Spacing.sm
        )
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: Layout.minTouchTarget).isActive = true
    }

    private func makeAgentMenu(agents: [AgentDto], selected: AgentDto?) -> UIMenu {
        let actions = agents.map { agent in
            let identity = RuntimeIdentity.resolve(id: agent.id, fallbackName: agent.name)
            return UIAction(
                title: identity.displayName,
                state: agent.id == selected?.id ? .on : .off
            ) { [weak self] _ in
                self?.viewModel.selectAgent(agent)
            }
        }
        return UIMenu(
            title: "选择 Agent",
            children: actions.isEmpty
                ? [UIAction(title: "暂无可用 Agent", attributes: .disabled) { _ in }]
                : actions
        )
    }

    @objc private func permissionChanged() {
        viewModel.selectPermissionMode(at: permissionControl.selectedSegmentIndex)
    }

    @objc private func cancel() {
        dismiss(animated: true)
    }

    private func start() {
        let state = viewModel.state
        guard let workspace = state.selectedWorkspace, let agent = state.selectedAgent else { return }
        onStart?(workspace, agent, state.selectedPermissionMode)
    }
}
