export function preserveQuizScrollPosition(container) {
    const positions = [];
    for (let ancestor = container.parentElement; ancestor; ancestor = ancestor.parentElement) {
        positions.push({ element: ancestor, top: ancestor.scrollTop, left: ancestor.scrollLeft });
    }
    return () => {
        positions.forEach(({ element, top, left }) => {
            if (element.scrollTop !== top) element.scrollTop = top;
            if (element.scrollLeft !== left) element.scrollLeft = left;
        });
    };
}
