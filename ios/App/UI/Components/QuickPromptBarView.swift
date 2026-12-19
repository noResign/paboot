import PabootProtocol
import UIKit

/// 输入框上方横向可滑动的快捷输入胶囊条。
final class QuickPromptBarView: UIView {
    var onPick: ((QuickPromptDto) -> Void)?
    var onManage: (() -> Void)?

    private let scrollView = UIScrollView()
    private let stack = UIStackView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear

        scrollView.showsHorizontalScrollIndicator = false
        scrollView.alwaysBounceHorizontal = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false

        stack.axis = .horizontal
        stack.spacing = 8
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false

        addSubview(scrollView)
        scrollView.addSubview(stack)

        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: 36),
            scrollView.topAnchor.constraint(equalTo: topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: trailingAnchor),

            stack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            stack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.md),
            stack.heightAnchor.constraint(equalTo: scrollView.frameLayoutGuide.heightAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(prompts: [QuickPromptDto]) {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for prompt in prompts {
            let button = makeChip(
                title: QuickPromptPreferences.displayTitle(for: prompt),
                symbolName: "bolt.fill",
                tint: Theme.Colors.primary,
                filled: false
            ) { [weak self] in
                self?.onPick?(prompt)
            }
            stack.addArrangedSubview(button)
        }

        let addButton = makeChip(
            title: prompts.isEmpty ? "添加快捷输入" : "",
            symbolName: "plus",
            tint: Theme.Colors.textSecondary,
            filled: true
        ) { [weak self] in
            self?.onManage?()
        }
        addButton.accessibilityLabel = "管理快捷输入"
        stack.addArrangedSubview(addButton)
    }

    private func makeChip(
        title: String,
        symbolName: String,
        tint: UIColor,
        filled: Bool,
        action: @escaping () -> Void
    ) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.title = title.isEmpty ? nil : title
        config.image = UIImage(
            systemName: symbolName,
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 11, weight: .semibold)
        )
        config.imagePadding = title.isEmpty ? 0 : 4
        config.contentInsets = NSDirectionalEdgeInsets(
            top: 5,
            leading: title.isEmpty ? 9 : 10,
            bottom: 5,
            trailing: title.isEmpty ? 9 : 10
        )
        config.baseForegroundColor = title.isEmpty ? tint : Theme.Colors.textPrimary
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var out = incoming
            out.font = Typography.caption
            return out
        }

        let button = UIButton(configuration: config)
        button.tintColor = tint
        button.backgroundColor = filled ? Theme.Colors.surface2 : Theme.Colors.surface
        button.layer.cornerRadius = 14
        button.layer.borderWidth = 1
        button.layer.borderColor = Theme.Colors.border.cgColor
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return button
    }
}
