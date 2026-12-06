import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FolderGit2 } from "lucide-react";
import { api } from "./api.js";
import { FeatureError, FeatureLoading } from "./feature-ui.js";
import { SearchSelect, type SearchSelectOption } from "./ui/index.js";
import "./github-source-picker.css";

interface GithubRepository {
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}
interface RepositoryPage {
  repositories: GithubRepository[];
  page: number;
  nextPage: number | null;
}
interface BranchPage {
  branches: string[];
  page: number;
  nextPage: number | null;
}

/** Optional browsing complements the manual repository and ref inputs. */
export function GithubSourcePicker({
  repository,
  branch,
  disabled = false,
  onChange,
}: {
  repository: string;
  branch: string;
  disabled?: boolean;
  onChange: (selection: { repository: string; branch: string }) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [branchPagination, setBranchPagination] = useState({ repository, page: 1 });
  const branchPage = branchPagination.repository === repository ? branchPagination.page : 1;
  const repositoryValid = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(
    repository,
  );
  const repositories = useQuery({
    queryKey: ["github-repositories", page],
    enabled: open && !disabled,
    retry: false,
    queryFn: ({ signal }) =>
      api<RepositoryPage>(`/integrations/github/repositories?page=${page}`, { signal }),
  });
  const branches = useQuery({
    queryKey: ["github-branches", repository, branchPage],
    enabled: open && !disabled && repositoryValid,
    retry: false,
    queryFn: ({ signal }) =>
      api<BranchPage>(
        `/integrations/github/repositories/${repository.split("/").map(encodeURIComponent).join("/")}/branches?page=${branchPage}`,
        { signal },
      ),
  });
  const items = repositories.data?.repositories ?? [];
  const refs = branches.data?.branches ?? [];

  const repositoryOptions: SearchSelectOption[] = [
    ...(repository && !items.some((item) => item.fullName === repository)
      ? [{ value: repository, label: `Current: ${repository}`, description: "Manually entered" }]
      : []),
    ...items.map((item) => ({
      value: item.fullName,
      label: item.fullName,
      description: item.private ? `Private · default ${item.defaultBranch}` : `Public · default ${item.defaultBranch}`,
      keywords: [item.owner, item.name, item.defaultBranch],
    })),
  ];

  const branchOptions: SearchSelectOption[] = [
    ...(branch && !refs.includes(branch)
      ? [{ value: branch, label: `Current: ${branch}`, description: "Manually entered" }]
      : []),
    ...refs.map((ref) => ({ value: ref, label: ref })),
  ];

  return (
    <div className="github-source-picker">
      <button
        type="button"
        className="button button-small"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={`${id}-picker`}
        onClick={() => setOpen((value) => !value)}
      >
        <FolderGit2 size={15} aria-hidden="true" />
        {open ? "Hide GitHub browser" : "Browse GitHub repositories"}
      </button>
      {open ? (
        <div id={`${id}-picker`} className="sv-github-picker-panel">
          <p className="sv-github-picker-help">
            Choose a repository and branch, or enter them manually below. Choosing an item does not
            deploy it.
          </p>
          <div className="form-grid">
            <div className="sv-github-picker-col" aria-busy={repositories.isFetching}>
              <label id={`${id}-repository-label`} htmlFor={`${id}-repository`}>
                Available GitHub repositories
              </label>
              <SearchSelect
                id={`${id}-repository`}
                ariaLabelledBy={`${id}-repository-label`}
                size="sm"
                value={repository}
                options={repositoryOptions}
                disabled={disabled || repositories.isFetching || Boolean(repositories.error)}
                placeholder="Choose a repository"
                searchPlaceholder="Search repositories..."
                emptyLabel="No matching repositories on this page"
                onChange={(nextRepository) => {
                  const item = items.find((entry) => entry.fullName === nextRepository);
                  if (item) {
                    setBranchPagination({ repository: item.fullName, page: 1 });
                    onChange({ repository: item.fullName, branch: item.defaultBranch });
                  } else {
                    setBranchPagination({ repository: nextRepository, page: 1 });
                    onChange({ repository: nextRepository, branch });
                  }
                }}
              />
              {repositories.isFetching ? (
                <FeatureLoading label="Loading repositories" />
              ) : repositories.isSuccess && items.length === 0 ? (
                <p className="sv-github-picker-note">No repositories are available on this page.</p>
              ) : null}
              <FeatureError error={repositories.error} />
              {repositories.error ? (
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => void repositories.refetch()}
                >
                  Retry repository list
                </button>
              ) : null}
              <div className="heading-actions sv-github-picker-pager">
                <button
                  type="button"
                  className="button button-small"
                  aria-label="Previous repositories"
                  disabled={page === 1 || repositories.isFetching}
                  onClick={() => setPage((value) => value - 1)}
                >
                  Previous
                </button>
                <span>Page {page}</span>
                <button
                  type="button"
                  className="button button-small"
                  aria-label="Next repositories"
                  disabled={!repositories.data?.nextPage || repositories.isFetching}
                  onClick={() => setPage(repositories.data!.nextPage!)}
                >
                  Next
                </button>
              </div>
            </div>

            <div className="sv-github-picker-col" aria-busy={branches.isFetching}>
              <label id={`${id}-branch-label`} htmlFor={`${id}-branch`}>
                Available GitHub branches
              </label>
              <SearchSelect
                id={`${id}-branch`}
                ariaLabelledBy={`${id}-branch-label`}
                size="sm"
                value={branch}
                options={branchOptions}
                disabled={
                  disabled || !repositoryValid || branches.isFetching || Boolean(branches.error)
                }
                placeholder="Choose a branch"
                searchPlaceholder="Search branches..."
                emptyLabel="No matching branches on this page"
                onChange={(nextBranch) => onChange({ repository, branch: nextBranch })}
              />
              {branches.isFetching ? (
                <FeatureLoading label="Loading branches" />
              ) : !repositoryValid ? (
                <p className="sv-github-picker-note">
                  Choose or enter a repository to load its branches.
                </p>
              ) : branches.isSuccess && refs.length === 0 ? (
                <p className="sv-github-picker-note">No branches are available on this page.</p>
              ) : null}
              <FeatureError error={branches.error} />
              {branches.error ? (
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => void branches.refetch()}
                >
                  Retry branch list
                </button>
              ) : null}
              <div className="heading-actions sv-github-picker-pager">
                <button
                  type="button"
                  className="button button-small"
                  aria-label="Previous branches"
                  disabled={branchPage === 1 || branches.isFetching || !repositoryValid}
                  onClick={() => setBranchPagination({ repository, page: branchPage - 1 })}
                >
                  Previous
                </button>
                <span>Page {branchPage}</span>
                <button
                  type="button"
                  className="button button-small"
                  aria-label="Next branches"
                  disabled={
                    !branches.data?.nextPage || branches.isFetching || !repositoryValid
                  }
                  onClick={() =>
                    setBranchPagination({ repository, page: branches.data!.nextPage! })
                  }
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div id={`${id}-picker`} hidden />
      )}
    </div>
  );
}
