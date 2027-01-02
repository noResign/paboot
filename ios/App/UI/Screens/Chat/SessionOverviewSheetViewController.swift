import Combine
import PabootProtocol
import UIKit

/// 会话右上角「会话概览」底部弹层：简洁一句话列表，支持手动增删改与一键整理。
final class SessionOverviewSheetViewController: UIViewController {
    private static let maxChars = 160

    private let viewModel: ChatViewModel
    private var cancellables = Set<AnyCancellable>()
    private var editingItemId: String?
    private var editingDraft: String = ""

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let errorBanner = UILabel()
    private let emptyLabel = UILabel()
    private let listStack = UIStackView()
    private let addBar = UIView()
    private let addField = UITextField()
    private let addButton = UIButton(type: .system)
    private lazy var organizeBarButton = UIBarButtonItem(
        title: "一键整理",
        style: .plain,
        target: self,
        action: #selector(handleOrganize)
    )

    init(viewModel: ChatViewModel) {
        self.viewModel = viewModel
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "会话概览"
        view.backgroundColor = Theme.Colors.background
        navigationItem.leftBarButtonItem = organizeBarButton
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .close,
            target: self,
            action: #selector(close)
        )

        configureLayout()
        bind()
        viewModel.loadSessionOverview(silent: false)
    }

    @objc private func close() {
        viewModel.clearOverviewError()
        dismiss(animated: true)
    }

    @objc private func handleOrganize() {
        viewModel.organizeOverview { [weak self] in
            self?.dismiss(animated: true)
        }
    }

    @objc private func handleAdd() {
        let text = (addField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let clipped = String(text.prefix(Self.maxChars))
        viewModel.addOverviewItem(clipped)
        addField.text = ""
        addButton.isEnabled = false
    }

    @objc private func handleAddTextChanged() {
        if let text = addField.text, text.count > Self.maxChars {
            addField.text = String(text.prefix(Self.maxChars))
        }
        let hasText = !(addField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        addButton.isEnabled = hasText && !viewModel.overview.state.saving
    }

    private func configureLayout() {
        scrollView.alwaysBounceVertical = true
        scrollView.keyboardDismissMode = .interactive
        scrollView.translatesAutoresizingMaskIntoConstraints = false

        contentStack.axis = .vertical
        contentStack.spacing = Spacing.sm
        contentStack.translatesAutoresizingMaskIntoConstraints = false

        addBar.backgroundColor = Theme.Colors.background
        addBar.translatesAutoresizingMaskIntoConstraints = false

        let topSeparator = UIView()
        topSeparator.backgroundColor = UIColor.separator
        topSeparator.translatesAutoresizingMaskIntoConstraints = false

        addField.placeholder = "补充一句话概览…"
        addField.font = Typography.body
        addField.textColor = Theme.Colors.textPrimary
        addField.backgroundColor = Theme.Colors.surface
        addField.layer.cornerRadius = 10
        addField.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 10, height: 1))
        addField.leftViewMode = .always
        addField.returnKeyType = .done
        addField.addTarget(self, action: #selector(handleAddTextChanged), for: .editingChanged)
        addField.addTarget(self, action: #selector(handleAdd), for: .editingDidEndOnExit)
        addField.translatesAutoresizingMaskIntoConstraints = false

        addButton.setImage(UIImage(systemName: "plus.circle.fill"), for: .normal)
        addButton.tintColor = Theme.Colors.primary
        addButton.isEnabled = false
        addButton.addTarget(self, action: #selector(handleAdd), for: .touchUpInside)
        addButton.translatesAutoresizingMaskIntoConstraints = false

        addBar.addSubview(topSeparator)
        addBar.addSubview(addField)
        addBar.addSubview(addButton)

        view.addSubview(scrollView)
        view.addSubview(addBar)
        scrollView.addSubview(contentStack)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: addBar.topAnchor),

            addBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            addBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            addBar.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),

            topSeparator.topAnchor.constraint(equalTo: addBar.topAnchor),
            topSeparator.leadingAnchor.constraint(equalTo: addBar.leadingAnchor),
            topSeparator.trailingAnchor.constraint(equalTo: addBar.trailingAnchor),
            topSeparator.heightAnchor.constraint(equalToConstant: 1.0 / UIScreen.main.scale),

            addField.topAnchor.constraint(equalTo: addBar.topAnchor, constant: 10),
            addField.bottomAnchor.constraint(equalTo: addBar.bottomAnchor, constant: -10),
            addField.leadingAnchor.constraint(equalTo: addBar.leadingAnchor, constant: Spacing.md),
            addField.heightAnchor.constraint(equalToConstant: 38),

            addButton.leadingAnchor.constraint(equalTo: addField.trailingAnchor, constant: 8),
            addButton.trailingAnchor.constraint(equalTo: addBar.trailingAnchor, constant: -Spacing.md),
            addButton.centerYAnchor.constraint(equalTo: addField.centerYAnchor),
            addButton.widthAnchor.constraint(equalToConstant: 34),
            addButton.heightAnchor.constraint(equalToConstant: 34),

            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.md),
            contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -Spacing.lg),
            contentStack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.md),
            contentStack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.md),
            contentStack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -Spacing.md * 2),
        ])

        errorBanner.font = Typography.caption
        errorBanner.textColor = .systemRed
        errorBanner.numberOfLines = 0
        errorBanner.isHidden = true
        contentStack.addArrangedSubview(errorBanner)

        emptyLabel.text = "暂无概览条目。AI 会在有阶段进展时顺手提炼，你也可以在下方手动补充。"
        emptyLabel.font = Typography.caption
        emptyLabel.textColor = Theme.Colors.textSecondary
        emptyLabel.numberOfLines = 0
        emptyLabel.textAlignment = .center
        contentStack.addArrangedSubview(emptyLabel)

        listStack.axis = .vertical
        listStack.spacing = 8
        contentStack.addArrangedSubview(listStack)
    }

    private func bind() {
        viewModel.overview.$state
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.render()
            }
            .store(in: &cancellables)

        viewModel.$state
            .map(\.streaming)
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.updateOrganizeButton()
            }
            .store(in: &cancellables)

        viewModel.config.$state
            .map(\.permissionMode)
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.updateOrganizeButton()
            }
            .store(in: &cancellables)
    }

    private func updateOrganizeButton() {
        let overviewState = viewModel.overview.state
        organizeBarButton.title = overviewState.organizing ? "整理中…" : "一键整理"
        organizeBarButton.isEnabled = !overviewState.organizing
            && !viewModel.state.streaming
            && viewModel.config.state.permissionMode != "readOnly"
    }

    private func render() {
        let state = viewModel.overview.state
        title = "会话概览"
        updateOrganizeButton()

        if let error = state.error, !error.isEmpty {
            errorBanner.text = error
            errorBanner.isHidden = false
        } else {
            errorBanner.isHidden = true
        }

        let hasText = !(addField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        addField.isEnabled = !state.saving
        addButton.isEnabled = hasText && !state.saving

        emptyLabel.isHidden = !state.items.isEmpty
        for view in listStack.arrangedSubviews {
            listStack.removeArrangedSubview(view)
            view.removeFromSuperview()
        }
        for item in state.items {
            listStack.addArrangedSubview(makeRow(for: item, saving: state.saving))
        }
    }

    private func makeRow(for item: SessionOverviewItemDto, saving: Bool) -> UIView {
        let card = UIView()
        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = 10

        let dot = UIView()
        dot.backgroundColor = item.source == "user" ? Theme.Colors.primary : Theme.Colors.textSecondary
        dot.layer.cornerRadius = 2.5
        dot.translatesAutoresizingMaskIntoConstraints = false

        if editingItemId == item.id {
            let textView = UITextView()
            textView.text = editingDraft
            textView.font = Typography.body
            textView.textColor = Theme.Colors.textPrimary
            textView.backgroundColor = Theme.Colors.background
            textView.layer.cornerRadius = 8
            textView.layer.borderWidth = 1
            textView.layer.borderColor = Theme.Colors.primary.cgColor
            textView.textContainerInset = UIEdgeInsets(top: 8, left: 6, bottom: 8, right: 6)
            textView.isEditable = !saving
            textView.translatesAutoresizingMaskIntoConstraints = false

            let cancelBtn = UIButton(type: .system)
            cancelBtn.setTitle("取消", for: .normal)
            cancelBtn.tintColor = Theme.Colors.textSecondary
            cancelBtn.isEnabled = !saving
            cancelBtn.addAction(UIAction { [weak self] _ in
                self?.editingItemId = nil
                self?.editingDraft = ""
                self?.render()
            }, for: .touchUpInside)

            let saveBtn = UIButton(type: .system)
            saveBtn.setTitle("保存", for: .normal)
            saveBtn.tintColor = Theme.Colors.primary
            saveBtn.isEnabled = !saving
            saveBtn.addAction(UIAction { [weak self, weak textView] _ in
                let text = (textView?.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { return }
                self?.editingItemId = nil
                self?.editingDraft = ""
                self?.viewModel.updateOverviewItem(id: item.id, content: String(text.prefix(Self.maxChars)))
            }, for: .touchUpInside)

            let btnRow = UIStackView(arrangedSubviews: [UIView(), cancelBtn, saveBtn])
            btnRow.axis = .horizontal
            btnRow.spacing = 12
            btnRow.translatesAutoresizingMaskIntoConstraints = false

            card.addSubview(dot)
            card.addSubview(textView)
            card.addSubview(btnRow)

            NSLayoutConstraint.activate([
                dot.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 12),
                dot.topAnchor.constraint(equalTo: card.topAnchor, constant: 18),
                dot.widthAnchor.constraint(equalToConstant: 5),
                dot.heightAnchor.constraint(equalToConstant: 5),

                textView.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 10),
                textView.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -10),
                textView.topAnchor.constraint(equalTo: card.topAnchor, constant: 10),
                textView.heightAnchor.constraint(equalToConstant: 78),

                btnRow.leadingAnchor.constraint(equalTo: textView.leadingAnchor),
                btnRow.trailingAnchor.constraint(equalTo: textView.trailingAnchor),
                btnRow.topAnchor.constraint(equalTo: textView.bottomAnchor, constant: 6),
                btnRow.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -8),
            ])

            DispatchQueue.main.async { textView.becomeFirstResponder() }
            return card
        }

        let label = UILabel()
        label.text = item.content
        label.font = Typography.body
        label.textColor = Theme.Colors.textPrimary
        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false

        let editBtn = UIButton(type: .system)
        editBtn.setImage(UIImage(systemName: "pencil"), for: .normal)
        editBtn.tintColor = Theme.Colors.textSecondary
        editBtn.isEnabled = !saving
        editBtn.addAction(UIAction { [weak self] _ in
            self?.editingItemId = item.id
            self?.editingDraft = item.content
            self?.render()
        }, for: .touchUpInside)
        editBtn.translatesAutoresizingMaskIntoConstraints = false

        let deleteBtn = UIButton(type: .system)
        deleteBtn.setImage(UIImage(systemName: "trash"), for: .normal)
        deleteBtn.tintColor = .systemRed
        deleteBtn.isEnabled = !saving
        deleteBtn.addAction(UIAction { [weak self] _ in
            self?.viewModel.deleteOverviewItem(id: item.id)
        }, for: .touchUpInside)
        deleteBtn.translatesAutoresizingMaskIntoConstraints = false

        card.addSubview(dot)
        card.addSubview(label)
        card.addSubview(editBtn)
        card.addSubview(deleteBtn)

        NSLayoutConstraint.activate([
            dot.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 12),
            dot.topAnchor.constraint(equalTo: card.topAnchor, constant: 17),
            dot.widthAnchor.constraint(equalToConstant: 5),
            dot.heightAnchor.constraint(equalToConstant: 5),

            label.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 10),
            label.topAnchor.constraint(equalTo: card.topAnchor, constant: 10),
            label.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -10),
            label.trailingAnchor.constraint(equalTo: editBtn.leadingAnchor, constant: -6),

            editBtn.trailingAnchor.constraint(equalTo: deleteBtn.leadingAnchor, constant: -4),
            editBtn.centerYAnchor.constraint(equalTo: card.centerYAnchor),
            editBtn.widthAnchor.constraint(equalToConstant: 28),
            editBtn.heightAnchor.constraint(equalToConstant: 28),

            deleteBtn.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -8),
            deleteBtn.centerYAnchor.constraint(equalTo: card.centerYAnchor),
            deleteBtn.widthAnchor.constraint(equalToConstant: 28),
            deleteBtn.heightAnchor.constraint(equalToConstant: 28),
        ])

        return card
    }
}
