import { useAppStore } from "../../store/useAppStore";
import BookSourceDialog from "../../components/bookSourceDialog";

const BookSourcePage = () => {
  const isCollapsed = useAppStore((s) => s.sidebar.isCollapsed);
  return (
    <div
      className="book-source-page-container"
      style={
        isCollapsed
          ? { width: "calc(100vw - 90px)", left: "70px" }
          : undefined
      }
    >
      <BookSourceDialog variant="page" />
    </div>
  );
};

export default BookSourcePage;
