'use client';

import { useEffect, useState, type FormEvent } from 'react';
import InputField from '@/components/form/input/InputField';
import Label from '@/components/form/Label';
import Button from '@/components/ui/button/Button';
import { useAuth } from '@/context/AuthContext';
import { authenticatedFetch } from '@/lib/authenticatedFetch';
import { normalizeWorkerTagNumber, workerTagNumberPattern, type WorkerTag } from '@/lib/workerTags';

const dateFormatter = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium' });
const endpoint = '/api/admin/worker-tags';

export default function WorkerTagsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [tags, setTags] = useState<WorkerTag[]>([]);
  const [tagNumber, setTagNumber] = useState('');
  const [loading, setLoading] = useState(true);
  const [canCreate, setCanCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [archiving, setArchiving] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const validNumber = workerTagNumberPattern.test(tagNumber);

  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();

    async function loadTags() {
      try {
        const response = await authenticatedFetch(endpoint, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        if (controller.signal.aborted) return;
        setTags(result.tags);
        setCanCreate(true);
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(error instanceof Error ? error.message : 'Could not load tags.');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void loadTags();
    return () => controller.abort();
  }, [isAdmin]);

  async function createTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validNumber || !canCreate || saving) return;
    setSaving(true);
    setError('');
    setMessage('');

    try {
      const response = await authenticatedFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tagNumber }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);

      setTags(current => [result.tag, ...current]);
      setTagNumber('');
      setMessage(`Tag ${result.tag.tagNumber} created.`);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not create the tag.');
    } finally {
      setSaving(false);
    }
  }

  async function archiveTag(tag: WorkerTag) {
    const confirmed = window.confirm(
      `Archive tag ${tag.tagNumber}?

This will remove the tag from the active list and the check-in dropdown. It will still appear on past check-ins.`
    );
    if (!confirmed) return;

    setArchiving(tag.id);
    setError('');
    setMessage('');

    try {
      const response = await authenticatedFetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tagId: tag.id }),
      });
      const result = await response.json();
      if (response.status === 409) {
        setTags(current => current.map(entry => entry.id === tag.id ? { ...entry, available: false } : entry));
      }
      if (!response.ok) throw new Error(result.error);

      setTags(current => current.filter(entry => entry.id !== tag.id));
      setMessage(`Tag ${tag.tagNumber} archived.`);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not archive the tag.');
    } finally {
      setArchiving(null);
    }
  }

  if (!isAdmin) return <p className="p-6 text-gray-600 dark:text-gray-400">Only admins can manage worker tags.</p>;

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <h1 className="text-3xl font-bold text-gray-900 dark:text-white">Tags</h1>

      <div className="space-y-6 rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <form onSubmit={createTag} className="space-y-2">
          <Label htmlFor="tag-number">Tag number *</Label>
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-36 flex-1">
              <InputField
                id="tag-number"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                placeholder="6 digits"
                value={tagNumber}
                required
                error={tagNumber.length > 0 && !validNumber}
                hint={tagNumber.length > 0 && !validNumber ? 'Enter exactly six digits.' : undefined}
                onChange={event => setTagNumber(normalizeWorkerTagNumber(event.target.value))}
              />
            </div>
            <Button size="sm" type="submit" disabled={!validNumber || !canCreate || saving}>
              {saving ? 'Creating…' : 'Create'}
            </Button>
          </div>
        </form>

        {error && <p role="alert" className="text-sm text-error-600 dark:text-error-400">{error}</p>}
        {message && <p role="status" className="text-sm text-success-700 dark:text-success-400">{message}</p>}

        {loading ? (
          <p role="status" className="text-sm text-gray-600 dark:text-gray-400">Loading tags…</p>
        ) : tags.length === 0 ? (
          canCreate && <p className="text-sm text-gray-600 dark:text-gray-400">No tags at your location yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-200 bg-gray-50 text-gray-600 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400">
                <tr>
                  <th scope="col" className="px-3 py-3 font-medium">Tag</th>
                  <th scope="col" className="px-3 py-3 font-medium">Created date</th>
                  <th scope="col" className="px-3 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 text-gray-900 dark:divide-gray-700 dark:text-gray-200">
                {tags.map(tag => (
                  <tr key={tag.id}>
                    <td className="px-3 py-3 tabular-nums">{tag.tagNumber}</td>
                    <td className="px-3 py-3">{dateFormatter.format(new Date(tag.createdAt))}</td>
                    <td className="px-3 py-3 text-right">
                      {tag.available ? (
                        <button
                          type="button"
                          aria-label={`Archive tag ${tag.tagNumber}`}
                          disabled={archiving !== null}
                          onClick={() => void archiveTag(tag)}
                          className="rounded-md bg-error-50 px-2 py-1 font-medium text-error-700 hover:bg-error-100 disabled:opacity-50 dark:bg-error-900/30 dark:text-error-400 dark:hover:bg-error-900/50"
                        >
                          {archiving === tag.id ? 'Archiving…' : 'Archive'}
                        </button>
                      ) : (
                        <span className="text-gray-500 dark:text-gray-400">In use</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
