import type { MouseEvent } from 'react';

/**
 * Close a tab with a middle-click, as browsers do. The mousedown is swallowed
 * so the browser doesn't start auto-scroll (Windows/Linux) on the tab strip.
 */
export function middleClickToClose(close: () => void) {
    return {
        onMouseDown: (e: MouseEvent) => {
            if (e.button === 1) e.preventDefault();
        },
        onAuxClick: (e: MouseEvent) => {
            if (e.button !== 1) return;
            e.preventDefault();
            e.stopPropagation();
            close();
        },
    };
}
