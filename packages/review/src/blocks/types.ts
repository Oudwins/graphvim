import type { Block, BlockType } from "@graphvim/protocol";
import type { Component } from "solid-js";

export type BlockOf<T extends BlockType> = Extract<Block, { type: T }>;

// What every block view gets: its block, and its id on the page (the tab and
// enclosing block ids joined by "/"), which prefixes the keys of its folds and
// cursor stops so the same block content can appear twice. Everything else
// comes from `useReview()`.
export type BlockProps<T extends BlockType = BlockType> = {
	block: BlockOf<T>;
	id: string;
};

// A view for every block type.
export type BlockViews = { [T in BlockType]: Component<BlockProps<T>> };
