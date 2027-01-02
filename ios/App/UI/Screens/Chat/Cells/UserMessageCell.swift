import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit


final class UserMessageCell: UITableViewCell {
    static let reuseIdentifier = "UserMessageCell"

    private let bubble = UIView()
    private let label = UILabel()
    private let timeLabel = UILabel()
    private let attachmentsStack = UIStackView()

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)

        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        // Tinted, not full accent: a strong green bubble every other message
        // pulled the eye away from the assistant's answer.
        bubble.backgroundColor = Theme.Colors.primary.withAlphaComponent(0.24)
        bubble.layer.cornerRadius = Radius.bubble
        bubble.translatesAutoresizingMaskIntoConstraints = false

        label.numberOfLines = 0
        label.font = Typography.body
        label.textColor = Theme.Colors.textPrimary
        label.translatesAutoresizingMaskIntoConstraints = false
        bubble.addSubview(label)

        timeLabel.font = Typography.caption
        timeLabel.textColor = Theme.Colors.textMuted
        timeLabel.textAlignment = .right
        timeLabel.translatesAutoresizingMaskIntoConstraints = false

        attachmentsStack.axis = .horizontal
        attachmentsStack.spacing = 6
        attachmentsStack.translatesAutoresizingMaskIntoConstraints = false

        contentView.addSubview(attachmentsStack)
        contentView.addSubview(bubble)
        contentView.addSubview(timeLabel)

        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: bubble.topAnchor, constant: 9),
            label.bottomAnchor.constraint(equalTo: bubble.bottomAnchor, constant: -9),
            label.leadingAnchor.constraint(equalTo: bubble.leadingAnchor, constant: 13),
            label.trailingAnchor.constraint(equalTo: bubble.trailingAnchor, constant: -13),

            attachmentsStack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            attachmentsStack.leadingAnchor.constraint(greaterThanOrEqualTo: contentView.leadingAnchor, constant: 56),
            attachmentsStack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: Spacing.xs),

            bubble.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            bubble.leadingAnchor.constraint(greaterThanOrEqualTo: contentView.leadingAnchor, constant: 56),
            bubble.topAnchor.constraint(equalTo: attachmentsStack.bottomAnchor, constant: 4),

            timeLabel.topAnchor.constraint(equalTo: bubble.bottomAnchor, constant: 4),
            timeLabel.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            timeLabel.leadingAnchor.constraint(greaterThanOrEqualTo: contentView.leadingAnchor, constant: 56),
            timeLabel.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -Spacing.xs),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        text: String,
        sentAt: Int64,
        attachmentIds: [String] = [],
        loadImage: ((String, @escaping (UIImage?) -> Void) -> Void)? = nil
    ) {
        label.text = text
        let time = Formatters.messageTime(fromMilliseconds: sentAt)
        timeLabel.text = time
        timeLabel.isHidden = time.isEmpty

        attachmentsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        attachmentsStack.isHidden = attachmentIds.isEmpty
        for id in attachmentIds.prefix(8) {
            let imageView = UIImageView()
            imageView.contentMode = .scaleAspectFill
            imageView.clipsToBounds = true
            imageView.layer.cornerRadius = 9
            imageView.backgroundColor = Theme.Colors.surface2
            imageView.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                imageView.widthAnchor.constraint(equalToConstant: 68),
                imageView.heightAnchor.constraint(equalToConstant: 68),
            ])
            attachmentsStack.addArrangedSubview(imageView)
            loadImage?(id) { [weak imageView] image in
                guard let image else { return }
                DispatchQueue.main.async { imageView?.image = image }
            }
        }
    }
}

