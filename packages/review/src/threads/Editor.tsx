import { flush, onSettled } from "solid-js";
import { type EditorState, useReview } from "../context.ts";

const waitMessage = "Wait for the images to finish uploading";

// Numbers upload placeholders so two pasted images can't swap places.
let uploads = 0;

const message = (err: unknown) =>
	err instanceof Error ? err.message : String(err);

// The textarea editing a draft, if one is open (it may have been closed into
// a draft, or reopened, while an upload ran).
const openTextarea = (draft: string) =>
	[...document.querySelectorAll("textarea[data-draft]")].find(
		(el): el is HTMLTextAreaElement =>
			el instanceof HTMLTextAreaElement && el.dataset.draft === draft,
	);

// A markdown comment box. ⌘↵ / Ctrl-↵ submits, Escape closes. The draft is
// saved on every change, so the box comes back with it when it is reopened
// or re-rendered (a new document re-renders the tab). Pasted or dropped
// images upload through the host and hold their place with a placeholder,
// like github.com does.
export function CommentEditor(props: { state: EditorState }) {
	const review = useReview();
	const note = () => review.note(props.state.draft);
	const setNote = (text: string) => review.setNote(props.state.draft, text);
	const busy = () => review.isPosting(props.state.draft);
	let textarea: HTMLTextAreaElement | undefined;
	const save = (el: HTMLTextAreaElement) =>
		review.drafts.set(props.state.draft, el.value);

	onSettled(() => {
		const el = textarea;
		const draft = props.state.draft;
		if (!el) return;
		el.value = review.drafts.get(draft) ?? "";
		const focus = review.takeFocus(draft);
		if (focus) {
			el.focus();
			if (focus.selection) el.setSelectionRange(...focus.selection);
		}
		// Re-rendered with focus in it, the editor that replaces it keeps it.
		return () => {
			if (document.activeElement === el)
				review.keepFocus(draft, [el.selectionStart, el.selectionEnd]);
		};
	});

	const upload = (files: readonly File[]) => {
		const attach = review.host.mutations?.attach;
		const draft = props.state.draft;
		if (!attach || !textarea) return false;
		// Pasted text carries no files and goes in as usual.
		if (!files.length) return false;
		// A draft being posted takes no files; the browser does not open them
		// either.
		if (busy()) return true;
		const images = files.filter((file) => file.type.startsWith("image/"));
		if (images.length < files.length) setNote("Only images can be attached");
		for (const file of images) {
			const alt = file.name.replace(/[[\]\\]/g, "\\$&");
			const placeholder = `![Uploading ${alt} #${++uploads}…]()`;
			const inserted = `${placeholder}\n`;
			textarea.setRangeText(
				inserted,
				textarea.selectionStart,
				textarea.selectionEnd,
				"end",
			);
			save(textarea);
			const pending = review.uploading.get(draft) ?? new Set<string>();
			review.uploading.set(draft, pending.add(placeholder));
			let failure = "";
			attach(file)
				.catch((err: unknown) => {
					failure = `Upload failed: ${message(err)}`;
					return "";
				})
				.then((markdown) => {
					pending.delete(placeholder);
					// The editor that started the upload may be gone, closed or
					// re-rendered by a new document, so a failure goes to the
					// surface's status line.
					if (failure) review.engine()?.flash(failure);
					// The end of what the markdown replaces: the placeholder, and on
					// failure also the newline added with it, so the draft is as it
					// was before the upload.
					const end = (value: string, at: number) =>
						at +
						(failure && value.startsWith(inserted, at)
							? inserted.length
							: placeholder.length);
					const live = openTextarea(draft);
					if (!live) {
						const saved = review.drafts.get(draft);
						const at = saved?.indexOf(placeholder) ?? -1;
						if (saved !== undefined && at >= 0)
							review.drafts.set(
								draft,
								saved.slice(0, at) + markdown + saved.slice(end(saved, at)),
							);
						return;
					}
					const at = live.value.indexOf(placeholder);
					if (at >= 0) {
						live.setRangeText(markdown, at, end(live.value, at), "preserve");
						review.drafts.set(draft, live.value);
					}
					if (
						!failure &&
						!review.uploading.get(draft)?.size &&
						note() === waitMessage
					)
						setNote("");
				});
		}
		return true;
	};

	// The request outlives this editor: a new document re-renders it, and it
	// can be closed and reopened, so its outcome goes to the draft and to
	// whichever editor of the draft is open by then.
	const submit = async () => {
		const body = textarea?.value ?? "";
		const draft = props.state.draft;
		if (busy()) return;
		if (review.uploading.get(draft)?.size) return setNote(waitMessage);
		if (!body.trim()) return;
		review.drafts.set(draft, body);
		review.setPosting(draft, true);
		setNote("");
		try {
			await props.state.submit(body);
			review.setPosting(draft, false);
			// The editor is disabled while it posts, so the draft is what was
			// posted unless something else wrote it; only then do the draft and
			// its editor go.
			if (review.drafts.get(draft) !== body) return;
			review.drafts.delete(draft);
			if (review.editor()?.draft === draft) review.closeEditor();
		} catch (err) {
			review.setPosting(draft, false);
			setNote(message(err));
			flush();
			// With no editor of the draft on screen (none open, or its tab or
			// fold hidden), the status line says it; the note waits for the
			// editor to be shown again.
			const live = openTextarea(draft);
			if (live && !live.closest("[hidden]")) live.focus();
			else review.engine()?.flash(message(err));
		}
	};

	const onKeyDown = (ev: KeyboardEvent) => {
		ev.stopPropagation();
		if (ev.key === "Escape") {
			ev.preventDefault();
			review.closeEditor();
		} else if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
			ev.preventDefault();
			void submit();
		}
	};

	return (
		<div
			class={["gv-editor", { "is-floating": props.state.at === null }]}
			data-vim-ignore
		>
			<div class="gv-editor-title">{props.state.title}</div>
			<textarea
				ref={(el) => {
					textarea = el;
				}}
				data-draft={props.state.draft}
				rows={props.state.at === null ? 8 : 4}
				placeholder={props.state.placeholder}
				disabled={busy()}
				onKeyDown={onKeyDown}
				onInput={(ev) => save(ev.currentTarget)}
				onPaste={(ev) => {
					if (upload([...(ev.clipboardData?.files ?? [])])) ev.preventDefault();
				}}
				onDragOver={(ev) => ev.preventDefault()}
				onDrop={(ev) => {
					if (upload([...(ev.dataTransfer?.files ?? [])])) ev.preventDefault();
				}}
			/>
			<div class="gv-editor-note">{busy() ? "Posting…" : note()}</div>
		</div>
	);
}
