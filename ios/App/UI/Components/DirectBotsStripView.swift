import PabootProtocol
import UIKit

/// 会话页顶部的横向可滑动 Bots 头像条：点击头像直接进入对应 Bot 的 1:1 常驻对话，点击标题栏可收起。
final class DirectBotsStripView: UIView {
    static let expandedHeight: CGFloat = 114
    static let collapsedHeight: CGFloat = 38

    static func preferredHeight(collapsed: Bool) -> CGFloat {
        collapsed ? collapsedHeight : expandedHeight
    }

    var onSelectBot: ((AgentProfileDto) -> Void)?
    var onToggleCollapse: (() -> Void)?

    private var bots: [AgentProfileDto] = []
    private var directSessionsByAgent: [String: SessionDto] = [:]
    private var openingBotId: String?

    private let headerControl = UIControl()
    private let headerLabel = UILabel()
    private let countLabel = UILabel()
    private let chevronView = UIImageView()
    private let scrollView = UIScrollView()
    private let rowStack = UIStackView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.Colors.background

        headerLabel.text = "Bots"
        headerLabel.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        headerLabel.textColor = Theme.Colors.textSecondary
        headerLabel.isUserInteractionEnabled = false

        countLabel.font = Typography.caption
        countLabel.textColor = Theme.Colors.textMuted
        countLabel.isUserInteractionEnabled = false

        chevronView.tintColor = Theme.Colors.textMuted
        chevronView.contentMode = .scaleAspectFit
        chevronView.translatesAutoresizingMaskIntoConstraints = false
        chevronView.isUserInteractionEnabled = false

        let spacer = UIView()
        spacer.isUserInteractionEnabled = false
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)

        let headerRow = UIStackView(arrangedSubviews: [headerLabel, countLabel, spacer, chevronView])
        headerRow.axis = .horizontal
        headerRow.spacing = 6
        headerRow.alignment = .center
        headerRow.isUserInteractionEnabled = false
        headerRow.translatesAutoresizingMaskIntoConstraints = false

        headerControl.translatesAutoresizingMaskIntoConstraints = false
        headerControl.accessibilityLabel = "收起或展开 Bots"
        headerControl.addAction(UIAction { [weak self] _ in
            self?.onToggleCollapse?()
        }, for: .touchUpInside)
        headerControl.addSubview(headerRow)

        scrollView.showsHorizontalScrollIndicator = false
        scrollView.alwaysBounceHorizontal = true
        scrollView.translatesAutoresizingMaskIntoConstraints = false

        rowStack.axis = .horizontal
        rowStack.spacing = 12
        rowStack.alignment = .fill
        rowStack.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(rowStack)

        addSubview(headerControl)
        addSubview(scrollView)

        NSLayoutConstraint.activate([
            chevronView.widthAnchor.constraint(equalToConstant: 12),
            chevronView.heightAnchor.constraint(equalToConstant: 12),

            headerControl.topAnchor.constraint(equalTo: topAnchor, constant: 4),
            headerControl.leadingAnchor.constraint(equalTo: leadingAnchor),
            headerControl.trailingAnchor.constraint(equalTo: trailingAnchor),
            headerControl.heightAnchor.constraint(equalToConstant: 30),

            headerRow.leadingAnchor.constraint(equalTo: headerControl.leadingAnchor, constant: Spacing.lg),
            headerRow.trailingAnchor.constraint(equalTo: headerControl.trailingAnchor, constant: -Spacing.lg),
            headerRow.centerYAnchor.constraint(equalTo: headerControl.centerYAnchor),

            scrollView.topAnchor.constraint(equalTo: headerControl.bottomAnchor, constant: 4),
            scrollView.leadingAnchor.constraint(equalTo: leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: trailingAnchor),
            scrollView.heightAnchor.constraint(equalToConstant: 72),

            rowStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            rowStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
            rowStack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: Spacing.lg),
            rowStack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -Spacing.lg),
            rowStack.heightAnchor.constraint(equalTo: scrollView.frameLayoutGuide.heightAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        bots: [AgentProfileDto],
        directSessionsByAgent: [String: SessionDto],
        openingBotId: String?,
        collapsed: Bool
    ) {
        self.bots = bots
        self.directSessionsByAgent = directSessionsByAgent
        self.openingBotId = openingBotId
        countLabel.text = "\(bots.count)"
        chevronView.image = UIImage(systemName: collapsed ? "chevron.right" : "chevron.down")
        scrollView.isHidden = collapsed

        rowStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        guard !collapsed else { return }
        for bot in bots {
            let running = directSessionsByAgent[bot.id]?.running == true
            let opening = openingBotId == bot.id
            rowStack.addArrangedSubview(makeBotItem(bot, running: running, opening: opening))
        }
    }

    private func makeBotItem(_ bot: AgentProfileDto, running: Bool, opening: Bool) -> UIView {
        let button = UIControl()
        button.translatesAutoresizingMaskIntoConstraints = false
        button.widthAnchor.constraint(equalToConstant: 66).isActive = true
        button.isEnabled = openingBotId == nil
        button.addAction(UIAction { [weak self] _ in
            self?.onSelectBot?(bot)
        }, for: .touchUpInside)

        let tint = RuntimeIdentity.resolve(id: bot.backend).tint
        let isOffline = !bot.available && bot.kind != "peer"
        let avatar = UIView()
        avatar.translatesAutoresizingMaskIntoConstraints = false
        avatar.backgroundColor = tint.withAlphaComponent(isOffline ? 0.08 : 0.14)
        avatar.layer.cornerRadius = 14
        avatar.layer.cornerCurve = .continuous
        avatar.layer.borderWidth = 1
        avatar.layer.borderColor = (running ? tint : tint.withAlphaComponent(isOffline ? 0.18 : 0.30)).cgColor
        avatar.isUserInteractionEnabled = false
        avatar.alpha = isOffline ? 0.65 : 1.0

        let initial = String(bot.name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1))
        if opening {
            let spinner = UIActivityIndicatorView(style: .medium)
            spinner.color = tint
            spinner.transform = CGAffineTransform(scaleX: 0.75, y: 0.75)
            spinner.translatesAutoresizingMaskIntoConstraints = false
            spinner.startAnimating()
            avatar.addSubview(spinner)
            NSLayoutConstraint.activate([
                spinner.centerXAnchor.constraint(equalTo: avatar.centerXAnchor),
                spinner.centerYAnchor.constraint(equalTo: avatar.centerYAnchor),
            ])
        } else {
            let letter = UILabel()
            letter.text = initial.isEmpty ? "B" : initial
            letter.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
            letter.textColor = tint
            letter.translatesAutoresizingMaskIntoConstraints = false
            avatar.addSubview(letter)
            NSLayoutConstraint.activate([
                letter.centerXAnchor.constraint(equalTo: avatar.centerXAnchor),
                letter.centerYAnchor.constraint(equalTo: avatar.centerYAnchor),
            ])
        }

        let nameLabel = UILabel()
        nameLabel.text = bot.name
        nameLabel.font = Typography.caption
        nameLabel.textColor = Theme.Colors.textPrimary
        nameLabel.textAlignment = .center
        nameLabel.lineBreakMode = .byTruncatingTail
        nameLabel.translatesAutoresizingMaskIntoConstraints = false
        nameLabel.isUserInteractionEnabled = false

        button.addSubview(avatar)
        button.addSubview(nameLabel)

        NSLayoutConstraint.activate([
            avatar.topAnchor.constraint(equalTo: button.topAnchor, constant: 2),
            avatar.centerXAnchor.constraint(equalTo: button.centerXAnchor),
            avatar.widthAnchor.constraint(equalToConstant: 44),
            avatar.heightAnchor.constraint(equalToConstant: 44),

            nameLabel.topAnchor.constraint(equalTo: avatar.bottomAnchor, constant: 5),
            nameLabel.leadingAnchor.constraint(equalTo: button.leadingAnchor),
            nameLabel.trailingAnchor.constraint(equalTo: button.trailingAnchor),
            nameLabel.bottomAnchor.constraint(lessThanOrEqualTo: button.bottomAnchor),
        ])

        if running && !opening {
            let dot = UIView()
            dot.translatesAutoresizingMaskIntoConstraints = false
            dot.backgroundColor = Theme.Colors.primary
            dot.layer.cornerRadius = 5
            dot.layer.borderWidth = 2
            dot.layer.borderColor = Theme.Colors.background.cgColor
            dot.isUserInteractionEnabled = false
            button.addSubview(dot)
            NSLayoutConstraint.activate([
                dot.widthAnchor.constraint(equalToConstant: 10),
                dot.heightAnchor.constraint(equalToConstant: 10),
                dot.trailingAnchor.constraint(equalTo: avatar.trailingAnchor, constant: 1),
                dot.bottomAnchor.constraint(equalTo: avatar.bottomAnchor, constant: 1),
            ])
        } else if bot.isSpaceManager && !opening {
            let badge = UILabel()
            badge.translatesAutoresizingMaskIntoConstraints = false
            badge.text = "管"
            badge.font = UIFont.systemFont(ofSize: 9, weight: .semibold)
            badge.textColor = .white
            badge.backgroundColor = Theme.Colors.primary
            badge.textAlignment = .center
            badge.layer.cornerRadius = 7
            badge.layer.masksToBounds = true
            badge.layer.borderWidth = 1.5
            badge.layer.borderColor = Theme.Colors.background.cgColor
            badge.isUserInteractionEnabled = false
            button.addSubview(badge)
            NSLayoutConstraint.activate([
                badge.widthAnchor.constraint(equalToConstant: 15),
                badge.heightAnchor.constraint(equalToConstant: 15),
                badge.trailingAnchor.constraint(equalTo: avatar.trailingAnchor, constant: 2),
                badge.bottomAnchor.constraint(equalTo: avatar.bottomAnchor, constant: 2),
            ])
        }

        return button
    }
}
