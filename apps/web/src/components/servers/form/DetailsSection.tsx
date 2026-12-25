'use client';

import { useId, useState } from 'react';
import { ChevronDown, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { Group, ServerFormValues } from './types';

/**
 * Name, group, description, tags and notes: for finding the server later, not
 * for connecting. Below `xl`, where this stacks under the sign-in, the last
 * three fold away so saving isn't a long scroll.
 */
export function DetailsSection({
    form,
    update,
    groups,
    mode,
}: {
    form: ServerFormValues;
    update: (fields: Partial<ServerFormValues>) => void;
    groups: Group[];
    mode: 'create' | 'edit';
}) {
    const id = useId();
    const [open, setOpen] = useState(() => !!(form.description || form.tags.length || form.notes));
    const [tagInput, setTagInput] = useState('');

    const addTag = () => {
        const tag = tagInput.trim();
        if (tag && !form.tags.includes(tag)) {
            update({ tags: [...form.tags, tag] });
            setTagInput('');
        }
    };

    return (
        <div className="flex flex-1 flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`${id}-name`}>
                        Name
                        {mode === 'create' && (
                            <span className="font-normal text-muted-foreground"> (optional)</span>
                        )}
                    </Label>
                    <Input
                        id={`${id}-name`}
                        value={form.name}
                        onChange={(e) => update({ name: e.target.value })}
                        placeholder={
                            mode === 'create' ? form.host.trim() || 'Same as the host' : ''
                        }
                        maxLength={100}
                        autoComplete="off"
                        required={mode === 'edit'}
                    />
                </div>
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`${id}-group`}>Group</Label>
                    <Select
                        value={form.groupId || 'none'}
                        onValueChange={(v) => update({ groupId: v === 'none' ? '' : v })}
                    >
                        <SelectTrigger id={`${id}-group`}>
                            <SelectValue placeholder="No group" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="none">No group</SelectItem>
                            {groups.map((g) => (
                                <SelectItem key={g.id} value={g.id}>
                                    {g.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            </div>

            <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="flex min-h-9 items-center gap-1.5 self-start rounded-md text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:hidden"
            >
                <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} />
                Description, tags and notes
            </button>

            <div className={cn('flex-1 flex-col gap-4 xl:flex', open ? 'flex' : 'hidden')}>
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`${id}-description`}>Description</Label>
                    <Input
                        id={`${id}-description`}
                        value={form.description}
                        onChange={(e) => update({ description: e.target.value })}

                        placeholder="Production web server"
                    />
                </div>

                <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`${id}-tags`}>Tags</Label>
                    <div className="flex gap-2">
                        <Input
                            id={`${id}-tags`}
                            value={tagInput}
                            onChange={(e) => setTagInput(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    addTag();
                                }
                            }}
                            className="flex-1"
                            placeholder="production, linux, aws…"
                        />
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={addTag}
                            aria-label="Add tag"
                            className="h-10 px-3 sm:h-9"
                        >
                            <Plus className="w-3.5 h-3.5" />
                        </Button>
                    </div>
                    {form.tags.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                            {form.tags.map((tag) => (
                                <span
                                    key={tag}
                                    className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground"
                                >
                                    {tag}
                                    <button
                                        type="button"
                                        aria-label={`Remove ${tag}`}
                                        onClick={() =>
                                            update({
                                                tags: form.tags.filter((t) => t !== tag),
                                            })
                                        }
                                        className="text-muted-foreground transition-colors hover:text-danger"
                                    >
                                        <X className="w-3 h-3" />
                                    </button>
                                </span>
                            ))}
                        </div>
                    )}
                </div>

                <div className="flex flex-1 flex-col gap-1.5">
                    <Label htmlFor={`${id}-notes`}>Notes</Label>
                    <Textarea
                        id={`${id}-notes`}
                        value={form.notes}
                        onChange={(e) => update({ notes: e.target.value })}
                        className="min-h-[96px] flex-1 resize-none"
                        placeholder="Additional notes…"
                    />
                </div>
            </div>
        </div>
    );
}
