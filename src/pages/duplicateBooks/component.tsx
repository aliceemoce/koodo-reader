import { useAppStore } from "../../store/useAppStore";
import DuplicateBookCleaner from "../../components/duplicateBookCleaner";

const DuplicateBooksPage = () => {
  const isCollapsed = useAppStore((s) => s.sidebar.isCollapsed);
  return (
    <div
      className="dup-book-page-container"
      style={
        isCollapsed
          ? { width: "calc(100vw - 90px)", left: "70px" }
          : undefined
      }
    >
      <DuplicateBookCleaner />
    </div>
  );
};

export default DuplicateBooksPage;
