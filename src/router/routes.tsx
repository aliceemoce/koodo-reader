import BookList from "../containers/lists/bookList";
import DeletedBookList from "../containers/lists/deletedBookList";
import NoteList from "../containers/lists/noteList";
import EmptyPage from "../containers/emptyPage";
import KeywordSearchPage from "../pages/keywordSearch";
import BookSourcePage from "../pages/bookSource";
import DuplicateBooksPage from "../pages/duplicateBooks";

export const routes = [
  { path: "empty", component: EmptyPage },
  { path: "keyword-search", component: KeywordSearchPage },
  { path: "book-source", component: BookSourcePage },
  { path: "duplicate-books", component: DuplicateBooksPage },
  { path: "note", component: NoteList },
  { path: "highlight", component: NoteList },
  { path: "home", component: BookList },
  { path: "shelf", component: BookList },
  { path: "favorite", component: BookList },
  { path: "trash", component: DeletedBookList },
];

