import Combine
import PabootProtocol
import UIKit

/// 转发 Bot 结论到另一个会话的 Sheet（支持搜索选会话、补充说明、编辑结论、发送 / 发送并跳转）。
final class ForwardMessageViewController: UIViewController {
    var onForwarded: ((_ target: SessionDto, _ jump: Bool) -> Void)?

    private let viewModel: ChatViewModel
    private let speakerName: String?
    private var cancellables = Set<AnyCancellable>()

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let searchField = UITextField()
    private let targetsStack = UIStackView()
    private let emptyTargetsLabel = UILabel()
    private let loadingSpinner = UIActivityIndicatorView(style: .medium)
    private let noteField = UITextField()
    private let toggleConclusionButton = UIButton(type: .system)
    private let conclusionTextView = UITextView()
    private let errorLabel = UILabel()
    private let sendButton = UIButton(type: .system)
    private let sendAndJumpButton = UIButton(type: .system)

    private var allTargets: [SessionDto] = []
    private var selectedTargetId: String?
    private var conclusionExpanded = false

    init(viewModel: ChatViewModel, speakerName: String?, initialConclusion: String) {
        self.viewModel = viewModel
        self.speakerName = speakerName
        super.init(nibName: nil, bundle: nil)
        conclusionTextView.text = initialConclusion
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "发送到其他会话"
        view.backgroundColor = Theme.Colors.background
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "取消",
            style: .plain,
            target: self,
            action: #selector(close)
        )

        configureLayout()
        bind()
        viewModel.loadForwardTargets()
    }

    @objc private func close() {
        viewModel.clearForwardError()
        dismiss(animated: true)
    }

    private func configureLayout() {
        scrollView.alwaysBounceVertical = true
        scrollView.keyboardDismissMode = .interactive
        scrollView.translatesAutoresizingMaskIntoConstraints = false

        contentStack.axis = .vertical
        contentStack.spacing = Spacing.md
        contentStack.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(scrollView)
        scrollView.addSubview(contentStack)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.md),
            contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -Spacing.lg),
            contentStack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.lg),
            contentStack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.lg),
            contentStack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -Spacing.lg * 2),
        ])

        searchField.placeholder = "搜索会话标题或 Bot…"
        searchField.font = Typography.body
        searchField.textColor = Theme.Colors.textPrimary
        searchField.backgroundColor = Theme.Colors.surface
        searchField.layer.cornerRadius = 10
        searchField.layer.borderWidth = 1
        searchField.layer.borderColor = Theme.Colors.border.cgColor
        searchField.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        searchField.leftViewMode = .always
        searchField.heightAnchor.constraint(equalToConstant: 40).isActive = true
        searchField.addTarget(self, action: #selector(searchChanged), for: .editingChanged)
        contentStack.addArrangedSubview(searchField)

        loadingSpinner.hidesWhenStopped = true
        contentStack.addArrangedSubview(loadingSpinner)

        emptyTargetsLabel.font = Typography.caption
        emptyTargetsLabel.textColor = Theme.Colors.textSecondary
        emptyTargetsLabel.isHidden = true
        contentStack.addArrangedSubview(emptyTargetsLabel)

        targetsStack.axis = .vertical
        targetsStack.spacing = 6
        contentStack.addArrangedSubview(targetsStack)

        let noteHeader = UILabel()
        noteHeader.text = "补充说明（可选）"
        noteHeader.font = Typography.caption
        noteHeader.textColor = Theme.Colors.textSecondary
        contentStack.addArrangedSubview(noteHeader)

        noteField.placeholder = "例如：是否存在这些问题："
        noteField.font = Typography.body
        noteField.textColor = Theme.Colors.textPrimary
        noteField.backgroundColor = Theme.Colors.surface
        noteField.layer.cornerRadius = 10
        noteField.layer.borderWidth = 1
        noteField.layer.borderColor = Theme.Colors.border.cgColor
        noteField.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        noteField.leftViewMode = .always
        noteField.heightAnchor.constraint(equalToConstant: 42).isActive = true
        contentStack.addArrangedSubview(noteField)

        var toggleConfig = UIButton.Configuration.tinted()
        toggleConfig.baseBackgroundColor = Theme.Colors.surface2
        toggleConfig.baseForegroundColor = Theme.Colors.textSecondary
        toggleConfig.cornerStyle = .medium
        toggleConfig.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 12)
        toggleConclusionButton.configuration = toggleConfig
        toggleConclusionButton.contentHorizontalAlignment = .leading
        toggleConclusionButton.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.conclusionExpanded.toggle()
            self.conclusionTextView.isHidden = !self.conclusionExpanded
            self.updateConclusionHeader()
        }, for: .touchUpInside)
        contentStack.addArrangedSubview(toggleConclusionButton)

        conclusionTextView.font = Typography.body
        conclusionTextView.textColor = Theme.Colors.textPrimary
        conclusionTextView.backgroundColor = Theme.Colors.surface
        conclusionTextView.layer.cornerRadius = 10
        conclusionTextView.layer.borderWidth = 1
        conclusionTextView.layer.borderColor = Theme.Colors.border.cgColor
        conclusionTextView.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
        conclusionTextView.heightAnchor.constraint(equalToConstant: 140).isActive = true
        conclusionTextView.isHidden = true
        contentStack.addArrangedSubview(conclusionTextView)
        updateConclusionHeader()

        errorLabel.font = Typography.caption
        errorLabel.textColor = Theme.Colors.error
        errorLabel.numberOfLines = 0
        errorLabel.isHidden = true
        contentStack.addArrangedSubview(errorLabel)

        var sendConfig = UIButton.Configuration.bordered()
        sendConfig.title = "发送"
        sendConfig.cornerStyle = .medium
        sendButton.configuration = sendConfig
        sendButton.addAction(UIAction { [weak self] _ in
            self?.submit(jump: false)
        }, for: .touchUpInside)

        var jumpConfig = UIButton.Configuration.filled()
        jumpConfig.title = "发送并跳转"
        jumpConfig.baseBackgroundColor = Theme.Colors.primary
        jumpConfig.baseForegroundColor = .white
        jumpConfig.cornerStyle = .medium
        sendAndJumpButton.configuration = jumpConfig
        sendAndJumpButton.addAction(UIAction { [weak self] _ in
            self?.submit(jump: true)
        }, for: .touchUpInside)

        let actionRow = UIStackView(arrangedSubviews: [UIView(), sendButton, sendAndJumpButton])
        actionRow.axis = .horizontal
        actionRow.spacing = 10
        contentStack.addArrangedSubview(actionRow)
    }

    private func bind() {
        viewModel.$state
            .sink { [weak self] state in
                self?.render(state)
            }
            .store(in: &cancellables)
    }

    @objc private func searchChanged() {
        rebuildTargetList()
    }

    private func render(_ state: ChatViewModel.State) {
        allTargets = state.forwardTargets
        if state.forwardTargetsLoading && allTargets.isEmpty {
            loadingSpinner.startAnimating()
        } else {
            loadingSpinner.stopAnimating()
        }
        rebuildTargetList()
        errorLabel.text = state.forwardError
        errorLabel.isHidden = state.forwardError == nil || state.forwardError?.isEmpty == true
        let enabled = selectedTarget() != nil && !state.forwardSubmitting
        sendButton.isEnabled = enabled
        sendAndJumpButton.isEnabled = enabled
    }

    private func filteredTargets() -> [SessionDto] {
        let q = (searchField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return allTargets }
        return allTargets.filter { s in
            let title = (s.directAgentName ?? s.title ?? "未命名会话").lowercased()
            return title.contains(q) || s.runtime.lowercased().contains(q)
        }
    }

    private func selectedTarget() -> SessionDto? {
        filteredTargets().first { $0.id == selectedTargetId }
    }

    private func rebuildTargetList() {
        let filtered = filteredTargets()
        if selectedTargetId == nil || !filtered.contains(where: { $0.id == selectedTargetId }) {
            selectedTargetId = filtered.first?.id
        }
        targetsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }

        if filtered.isEmpty && !viewModel.state.forwardTargetsLoading {
            emptyTargetsLabel.text = allTargets.isEmpty ? "当前工作区没有其他可转发的会话" : "没有匹配的会话"
            emptyTargetsLabel.isHidden = false
        } else {
            emptyTargetsLabel.isHidden = true
            for session in filtered.prefix(8) {
                targetsStack.addArrangedSubview(makeTargetRow(session))
            }
        }
        let enabled = selectedTarget() != nil && !viewModel.state.forwardSubmitting
        sendButton.isEnabled = enabled
        sendAndJumpButton.isEnabled = enabled
    }

    private func makeTargetRow(_ session: SessionDto) -> UIView {
        let selected = session.id == selectedTargetId
        let button = UIControl()
        button.backgroundColor = selected ? Theme.Colors.primary.withAlphaComponent(0.14) : Theme.Colors.surface
        button.layer.cornerRadius = 10
        button.layer.borderWidth = 1
        button.layer.borderColor = (selected ? Theme.Colors.primary : Theme.Colors.border).cgColor
        button.addAction(UIAction { [weak self] _ in
            self?.selectedTargetId = session.id
            self?.viewModel.clearForwardError()
            self?.rebuildTargetList()
        }, for: .touchUpInside)

        let title = (session.directAgentName?.isEmpty == false ? session.directAgentName : nil)
            ?? (session.title?.isEmpty == false ? session.title : nil)
            ?? "未命名会话"
        let titleLabel = UILabel()
        titleLabel.text = title
        titleLabel.font = Typography.body
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.isUserInteractionEnabled = false

        let badge = UILabel()
        badge.text = session.directAgentId != nil ? "1:1" : RuntimeIdentity.resolve(id: session.runtime).displayName
        badge.font = Typography.caption
        badge.textColor = Theme.Colors.textSecondary
        badge.setContentHuggingPriority(.required, for: .horizontal)
        badge.isUserInteractionEnabled = false

        let row = UIStackView(arrangedSubviews: [titleLabel, badge])
        if selected {
            let check = UIImageView(image: UIImage(systemName: "checkmark"))
            check.tintColor = Theme.Colors.primary
            check.setContentHuggingPriority(.required, for: .horizontal)
            check.isUserInteractionEnabled = false
            row.addArrangedSubview(check)
        }
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 8
        row.isUserInteractionEnabled = false
        row.translatesAutoresizingMaskIntoConstraints = false
        button.addSubview(row)

        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: button.topAnchor, constant: 10),
            row.bottomAnchor.constraint(equalTo: button.bottomAnchor, constant: -10),
            row.leadingAnchor.constraint(equalTo: button.leadingAnchor, constant: 12),
            row.trailingAnchor.constraint(equalTo: button.trailingAnchor, constant: -12),
        ])
        return button
    }

    private func updateConclusionHeader() {
        let count = conclusionTextView.text.count
        let prefix = (speakerName?.isEmpty == false) ? "来自「\(speakerName!)」的结论" : "待转发结论"
        let arrow = conclusionExpanded ? "收起" : "展开编辑"
        var config = toggleConclusionButton.configuration
        config?.title = "\(prefix) · \(count) 字（\(arrow)）"
        toggleConclusionButton.configuration = config
    }

    private func submit(jump: Bool) {
        guard let target = selectedTarget() else { return }
        let note = noteField.text ?? ""
        let conclusion = conclusionTextView.text ?? ""
        Task {
            let ok = await viewModel.forwardToSession(target: target, note: note, conclusion: conclusion)
            if ok {
                dismiss(animated: true) { [onForwarded] in
                    onForwarded?(target, jump)
                }
            }
        }
    }
}
