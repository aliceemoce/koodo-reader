import { useAppStore } from "../../store/useAppStore";
import KeywordSearchDialog from "../../components/keywordSearchDialog";

const KeywordSearchPage = () => {
  const isCollapsed = useAppStore((s) => s.sidebar.isCollapsed);
  return (
    <div
      className="keyword-search-page-container"
      style={
        isCollapsed
          ? { width: "calc(100vw - 90px)", left: "70px" }
          : undefined
      }
    >
      <KeywordSearchDialog variant="page" />
    </div>
  );
};

export default KeywordSearchPage;
