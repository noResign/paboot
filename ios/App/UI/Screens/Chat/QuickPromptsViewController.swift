import Combine
import PabootProtocol
import UIKit

/// 管理当前会话或 Bot 的快捷输入（显隐开关 + 列表点选 / 编辑 / 删除 + 新增）。
final class QuickPromptsViewController: UIViewController {
    var onPick: ((QuickPromptDto) -> Void)?
    var onToggleBarVisible: ((Bool) -> Void)?

    private let viewModel: ChatViewModel
    private let scopeDescription: String
    private var barVisible: Bool
    private var cancellables = Set<AnyCancellable>()

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let descLabel = UILabel()
    private let barSwitch = UISwitch()
    private let listStack = UIStackView()
    private let editorHeaderLabel = UILabel()
    private let labelField = UITextField()
    private let contentViewText = UITextView()
    private let errorLabel = UILabel()
    private let cancelEditButton = UIButton(type: .system)
    private let saveButton = UIButton(type: .system)

    private var editingPromptId: String?

    init(viewModel: ChatViewModel, scopeDescription: String, barVisible: Bool) {
        self.viewModel = viewModel
        self.scopeDescription = scopeDescription
        self.barVisible = barVisible
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "快捷输入"
        view.backgroundColor = Theme.Colors.background
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .close,
            target: self,
            action: #selector(close)
        )

        configureLayout()
        bind()
    }

    @objc private func close() {
        viewModel.clearQuickPromptError()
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

        descLabel.text = scopeDescription
        descLabel.font = Typography.caption
        descLabel.textColor = Theme.Colors.textSecondary
        descLabel.numberOfLines = 0
        contentStack.addArrangedSubview(descLabel)

        let switchTitle = UILabel()
        switchTitle.text = "在输入框上方显示"
        switchTitle.font = Typography.body
        switchTitle.textColor = Theme.Colors.textPrimary
        let switchSub = UILabel()
        switchSub.text = "点击胶囊直接填入输入框，不自动发送"
        switchSub.font = Typography.caption
        switchSub.textColor = Theme.Colors.textSecondary
        let switchTextStack = UIStackView(arrangedSubviews: [switchTitle, switchSub])
        switchTextStack.axis = .vertical
        switchTextStack.spacing = 2

        barSwitch.isOn = barVisible
        barSwitch.onTintColor = Theme.Colors.primary
        barSwitch.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.barVisible = self.barSwitch.isOn
            self.onToggleBarVisible?(self.barVisible)
        }, for: .valueChanged)

        let switchRow = UIStackView(arrangedSubviews: [switchTextStack, barSwitch])
        switchRow.axis = .horizontal
        switchRow.alignment = .center
        switchRow.spacing = Spacing.md
        contentStack.addArrangedSubview(switchRow)

        listStack.axis = .vertical
        listStack.spacing = 8
        contentStack.addArrangedSubview(listStack)

        editorHeaderLabel.text = "新增快捷输入"
        editorHeaderLabel.font = UIFont.systemFont(ofSize: 14, weight: .semibold)
        editorHeaderLabel.textColor = Theme.Colors.textPrimary
        contentStack.addArrangedSubview(editorHeaderLabel)

        labelField.placeholder = "短标题（可选，例如：审阅改动）"
        labelField.font = Typography.body
        labelField.textColor = Theme.Colors.textPrimary
        labelField.backgroundColor = Theme.Colors.surface
        labelField.layer.cornerRadius = 10
        labelField.layer.borderWidth = 1
        labelField.layer.borderColor = Theme.Colors.border.cgColor
        labelField.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        labelField.leftViewMode = .always
        labelField.heightAnchor.constraint(equalToConstant: 42).isActive = true
        contentStack.addArrangedSubview(labelField)

        contentViewText.font = Typography.body
        contentViewText.textColor = Theme.Colors.textPrimary
        contentViewText.backgroundColor = Theme.Colors.surface
        contentViewText.layer.cornerRadius = 10
        contentViewText.layer.borderWidth = 1
        contentViewText.layer.borderColor = Theme.Colors.border.cgColor
        contentViewText.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
        contentViewText.heightAnchor.constraint(equalToConstant: 96).isActive = true
        contentStack.addArrangedSubview(contentViewText)

        let contentHint = UILabel()
        contentHint.text = "上面填写要填入输入框的常用指令或提示词。"
        contentHint.font = Typography.caption
        contentHint.textColor = Theme.Colors.textMuted
        contentStack.addArrangedSubview(contentHint)

        errorLabel.font = Typography.caption
        errorLabel.textColor = Theme.Colors.error
        errorLabel.numberOfLines = 0
        errorLabel.isHidden = true
        contentStack.addArrangedSubview(errorLabel)

        cancelEditButton.setTitle("取消编辑", for: .normal)
        cancelEditButton.isHidden = true
        cancelEditButton.addAction(UIAction { [weak self] _ in
            self?.resetEditor()
        }, for: .touchUpInside)

        var saveConfig = UIButton.Configuration.filled()
        saveConfig.title = "添加"
        saveConfig.baseBackgroundColor = Theme.Colors.primary
        saveConfig.baseForegroundColor = .white
        saveConfig.cornerStyle = .medium
        saveButton.configuration = saveConfig
        saveButton.addAction(UIAction { [weak self] _ in
            self?.submitEditor()
        }, for: .touchUpInside)

        let buttonRow = UIStackView(arrangedSubviews: [UIView(), cancelEditButton, saveButton])
        buttonRow.axis = .horizontal
        buttonRow.spacing = 10
        buttonRow.alignment = .center
        contentStack.addArrangedSubview(buttonRow)
    }

    private func bind() {
        viewModel.$state
            .sink { [weak self] state in
                self?.render(state)
            }
            .store(in: &cancellables)
    }

    private func render(_ state: ChatViewModel.State) {
        listStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for prompt in state.quickPrompts {
            listStack.addArrangedSubview(makePromptRow(prompt, disabled: state.quickPromptSaving))
        }
        errorLabel.text = state.quickPromptError
        errorLabel.isHidden = state.quickPromptError == nil || state.quickPromptError?.isEmpty == true
        saveButton.isEnabled = !state.quickPromptSaving
        var config = saveButton.configuration
        config?.title = state.quickPromptSaving ? "保存中…" : (editingPromptId == nil ? "添加" : "保存")
        saveButton.configuration = config
    }

    private func makePromptRow(_ prompt: QuickPromptDto, disabled: Bool) -> UIView {
        let card = UIView()
        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = 10
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.cgColor

        let titleLabel = UILabel()
        titleLabel.text = QuickPromptPreferences.displayTitle(for: prompt)
        titleLabel.font = UIFont.systemFont(ofSize: 14, weight: .semibold)
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.numberOfLines = 1

        let bodyLabel = UILabel()
        bodyLabel.text = prompt.content
        bodyLabel.font = Typography.caption
        bodyLabel.textColor = Theme.Colors.textSecondary
        bodyLabel.numberOfLines = 2

        let textButton = UIControl()
        textButton.addAction(UIAction { [weak self] _ in
            self?.onPick?(prompt)
            self?.dismiss(animated: true)
        }, for: .touchUpInside)
        let textStack = UIStackView(arrangedSubviews: [titleLabel, bodyLabel])
        textStack.axis = .vertical
        textStack.spacing = 2
        textStack.isUserInteractionEnabled = false
        textStack.translatesAutoresizingMaskIntoConstraints = false
        textButton.addSubview(textStack)
        NSLayoutConstraint.activate([
            textStack.topAnchor.constraint(equalTo: textButton.topAnchor),
            textStack.bottomAnchor.constraint(equalTo: textButton.bottomAnchor),
            textStack.leadingAnchor.constraint(equalTo: textButton.leadingAnchor),
            textStack.trailingAnchor.constraint(equalTo: textButton.trailingAnchor),
        ])

        let editButton = UIButton(type: .system)
        editButton.setImage(UIImage(systemName: "pencil"), for: .normal)
        editButton.tintColor = Theme.Colors.textSecondary
        editButton.isEnabled = !disabled
        editButton.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.editingPromptId = prompt.id
            self.labelField.text = prompt.label
            self.contentViewText.text = prompt.content
            self.editorHeaderLabel.text = "编辑快捷输入"
            self.cancelEditButton.isHidden = false
            self.viewModel.clearQuickPromptError()
            var config = self.saveButton.configuration
            config?.title = "保存"
            self.saveButton.configuration = config
        }, for: .touchUpInside)

        let deleteButton = UIButton(type: .system)
        deleteButton.setImage(UIImage(systemName: "trash"), for: .normal)
        deleteButton.tintColor = Theme.Colors.error
        deleteButton.isEnabled = !disabled
        deleteButton.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            if self.editingPromptId == prompt.id { self.resetEditor() }
            Task { await self.viewModel.deleteQuickPrompt(id: prompt.id) }
        }, for: .touchUpInside)

        let row = UIStackView(arrangedSubviews: [textButton, editButton, deleteButton])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 8
        row.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(row)

        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: card.topAnchor, constant: 10),
            row.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -10),
            row.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 12),
            row.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -8),
            editButton.widthAnchor.constraint(equalToConstant: 32),
            deleteButton.widthAnchor.constraint(equalToConstant: 32),
        ])
        return card
    }

    private func resetEditor() {
        editingPromptId = nil
        labelField.text = ""
        contentViewText.text = ""
        editorHeaderLabel.text = "新增快捷输入"
        cancelEditButton.isHidden = true
        viewModel.clearQuickPromptError()
        var config = saveButton.configuration
        config?.title = "添加"
        saveButton.configuration = config
    }

    private func submitEditor() {
        let label = labelField.text ?? ""
        let content = contentViewText.text ?? ""
        guard !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            errorLabel.text = "请先填写填入内容"
            errorLabel.isHidden = false
            return
        }
        Task {
            let ok: Bool
            if let id = editingPromptId {
                ok = await viewModel.updateQuickPrompt(id: id, label: label, content: content)
            } else {
                ok = await viewModel.createQuickPrompt(label: label, content: content)
            }
            if ok {
                resetEditor()
            }
        }
    }
}
