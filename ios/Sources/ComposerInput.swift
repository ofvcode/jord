import SwiftUI
import ImageIO

// The same object backs the small, single-character image at the caret and its
// larger preview. TextKit moves it with the surrounding text during edits.
final class DraftPhoto: NSTextAttachment, Identifiable {
    let id = UUID()
    var upload: Attachment?
    var preview: UIImage?

    static func thumbnail(_ data: Data) async -> UIImage? {
        await Task.detached(priority: .userInitiated) {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 300,
                kCGImageSourceShouldCacheImmediately: true
            ]
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
            else { return nil }
            return UIImage(cgImage: thumbnail)
        }.value
    }

    @MainActor func configure(preview: UIImage?, font: UIFont) {
        self.preview = preview
        let side = ceil(font.lineHeight)
        let rect = CGRect(x: 0, y: 0, width: side, height: side)
        if let preview {
            image = UIGraphicsImageRenderer(size: rect.size).image { _ in
                UIBezierPath(roundedRect: rect, cornerRadius: side * 0.23).addClip()
                let scale = side / min(preview.size.width, preview.size.height)
                let size = CGSize(width: preview.size.width * scale, height: preview.size.height * scale)
                preview.draw(in: CGRect(x: (side - size.width) / 2, y: (side - size.height) / 2,
                                        width: size.width, height: size.height))
            }
        } else {
            image = UIImage(systemName: "photo")
        }
        bounds = rect.offsetBy(dx: 0, dy: (font.capHeight - side) / 2)
        accessibilityLabel = "Attached image"
    }
}

@MainActor @Observable
final class ComposerInput: NSObject, UITextViewDelegate {
    private(set) var photos: [DraftPhoto] = []
    @ObservationIgnored weak var view: UITextView?
    @ObservationIgnored weak var chat: Conversation?

    func insert(_ preview: UIImage?) -> DraftPhoto? {
        guard let view else { return nil }
        let font = view.font ?? UIFont.preferredFont(forTextStyle: .callout)
        let photo = DraftPhoto()
        photo.configure(preview: preview, font: font)
        let run = NSMutableAttributedString(attachment: photo)
        run.addAttributes(view.typingAttributes.filter { $0.key != .attachment }, range: NSRange(location: 0, length: 1))
        let index = min(view.selectedRange.location, view.textStorage.length)
        view.textStorage.insert(run, at: index)
        view.selectedRange = NSRange(location: index + 1, length: 0)
        textViewDidChange(view)
        view.scrollRangeToVisible(view.selectedRange)
        return photo
    }

    func remove(_ photo: DraftPhoto) {
        guard let view else { return }
        let storage = view.textStorage
        var match: NSRange?
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, range, stop in
            if value as? DraftPhoto === photo { match = range; stop.pointee = true }
        }
        guard let match else { return }
        let selection = view.selectedRange
        storage.deleteCharacters(in: match)
        let caret = selection.location - (selection.location > match.location ? 1 : 0)
        view.selectedRange = NSRange(location: min(caret, storage.length), length: 0)
        textViewDidChange(view)
    }

    func complete(_ photo: DraftPhoto, upload: Attachment) {
        // The user can delete a photo before the request returns.
        photo.upload = upload
        guard photos.contains(where: { $0 === photo }) else { return }
        syncUploads()
    }

    private func syncUploads() {
        guard let chat else { return }
        let attachments = chat.attachments.filter { !$0.isImage } + photos.compactMap(\.upload)
        if attachments.map(\.id) != chat.attachments.map(\.id) { chat.attachments = attachments }
    }

    func textViewDidChange(_ textView: UITextView) {
        guard let chat else { return }
        let storage = textView.textStorage
        var next: [DraftPhoto] = []
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, _, _ in
            if let photo = value as? DraftPhoto { next.append(photo) }
        }
        if photos.map(\.id) != next.map(\.id) {
            for (index, photo) in next.enumerated() { photo.accessibilityLabel = "Image \(index + 1)" }
            photos = next
            syncUploads()
        }
        chat.draft = storage.string
        textView.invalidateIntrinsicContentSize()
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
        // Typing immediately after a thumbnail must produce ordinary text.
        if textView.typingAttributes[.attachment] != nil {
            textView.typingAttributes.removeValue(forKey: .attachment)
        }
    }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        chat?.sending != true
    }

    func finishSending() {
        guard let chat, chat.draft.isEmpty, chat.attachments.isEmpty else { return }
        photos = []
        view?.text = ""
        view?.resignFirstResponder()
    }
}

struct DraftField: UIViewRepresentable {
    let chat: Conversation
    let input: ComposerInput
    let placeholder: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.backgroundColor = .clear
        view.showsVerticalScrollIndicator = false
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.font = .preferredFont(forTextStyle: .callout)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = .label
        view.text = chat.draft
        view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
        view.delegate = input
        input.view = view
        input.chat = chat
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        view.accessibilityLabel = placeholder
        if view.text != chat.draft && view.markedTextRange == nil {
            view.text = chat.draft
            view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        let height = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        let line = ceil(uiView.font?.lineHeight ?? 20)
        return CGSize(width: width, height: max(line, min(height, 6 * line)))
    }
}
