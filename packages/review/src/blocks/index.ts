import { DescriptionView } from "./Description.tsx";
import { DiffView } from "./Diff.tsx";
import { EntitiesView } from "./Entities.tsx";
import { ExcerptBlockView } from "./Excerpt.tsx";
import { FindingsView } from "./Findings.tsx";
import { GraphView } from "./Graph.tsx";
import { HighlightsView } from "./Highlights.tsx";
import { HtmlView } from "./Html.tsx";
import { InterfacesView } from "./Interfaces.tsx";
import { ProseView } from "./Prose.tsx";
import { PseudocodeView } from "./Pseudocode.tsx";
import { SectionView } from "./Section.tsx";
import { SuggestionsView } from "./Suggestions.tsx";
import { TableView } from "./Table.tsx";
import type { BlockViews } from "./types.ts";

// The view for every block type. A block type added to the protocol without
// a view here is a compile error.
export const blockViews: BlockViews = {
	description: DescriptionView,
	diff: DiffView,
	prose: ProseView,
	section: SectionView,
	entities: EntitiesView,
	excerpt: ExcerptBlockView,
	findings: FindingsView,
	graph: GraphView,
	highlights: HighlightsView,
	html: HtmlView,
	interfaces: InterfacesView,
	pseudocode: PseudocodeView,
	suggestions: SuggestionsView,
	table: TableView,
};
