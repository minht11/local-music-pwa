import { assign } from '#lib/helpers/utils/assign.ts'
import type { MenuAlignment, MenuPosition } from './types.ts'

const viewportPadding = 8

export const getMeasurementsFromAnchor = (
	menuRect: DOMRect,
	anchor: Element,
	align?: MenuAlignment,
): {
	top: number
	left: number
	originY: number
	originX: number
} => {
	const { horizontal: horizontalAlign = 'left', vertical: verticalAlign = 'top' } = align || {}

	const anchorRect = anchor.getBoundingClientRect()
	const top = verticalAlign === 'top' ? anchorRect.top : anchorRect.bottom - menuRect.height
	const left = horizontalAlign === 'left' ? anchorRect.left : anchorRect.right - menuRect.width

	return {
		top,
		left,
		originY: Math.abs(anchorRect.top - top + anchorRect.height / 2),
		originX: Math.abs(anchorRect.left - left + anchorRect.width / 2),
	}
}

interface MenuPositioning extends MenuPosition {
	originY?: number
	originX?: number
	width: number
	height: number
}

export const positionMenu = (menuEl: HTMLElement, pos: MenuPositioning): void => {
	const maxWidth = Math.max(0, window.innerWidth - viewportPadding * 2)
	const maxHeight = Math.max(0, window.innerHeight - viewportPadding * 2)
	const width = Math.min(pos.width, maxWidth)
	const height = Math.min(pos.height, maxHeight)
	const top = Math.max(
		viewportPadding,
		Math.min(pos.top, window.innerHeight - height - viewportPadding),
	)
	const left = Math.max(
		viewportPadding,
		Math.min(pos.left, window.innerWidth - width - viewportPadding),
	)

	assign(menuEl.style, {
		top: `${top}px`,
		left: `${left}px`,
		maxWidth: `${maxWidth}px`,
		maxHeight: `${maxHeight}px`,
		overflowY: 'auto',
		boxSizing: 'border-box',
		transformOrigin: `${pos.originX || 0}px ${pos.originY || 0}px`,
	})
}
