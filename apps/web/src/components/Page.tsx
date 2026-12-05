import type { JSX } from "@solidjs/web";

// The frame of the shell's own pages (not the review surface).
export function Page(props: { title: string; children: JSX.Element }) {
	return (
		<main class="mx-auto max-w-3xl px-6 py-12">
			<h1 class="mb-6 text-xl font-semibold">{props.title}</h1>
			{props.children}
		</main>
	);
}
