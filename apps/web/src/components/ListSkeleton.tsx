/** Rows of the loading placeholder (`.skeleton`) for a list that is fetched after the page opens; the words stay for screen readers. */
export function ListSkeleton({ text }: { text: string }) {
  return (
    <div className="skeleton-rows" role="status">
      <span className="sr-only">{text}</span>
      {[0, 1, 2].map((i) => (
        <span key={i} className="skeleton" />
      ))}
    </div>
  );
}
