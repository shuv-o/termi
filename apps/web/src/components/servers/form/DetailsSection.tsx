'use client';

import { useId, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { ServerFormValues } from './types';

/** Description, tags and notes: for finding the server later, not for connecting. */
export function DetailsSection({
    form,
    update,
}: {
    form: ServerFormValues;
    update: (fields: Partial<ServerFormValues>) => void;
}) {
    const id = useId();
    const [tagInput, setTagInput] = useState('');

    const addTag = () => {
        const tag = tagInput.trim();
        if (tag && !form.tags.includes(tag)) {
            update({ tags: [...form.tags, tag] });
            setTagInput('');
        }
    };

    return (
        <div className="space-y-4">
            <div className="space-y-1.5">
                <Label htmlFor={`${id}-description`}>Description</Label>
                <Input
                    id={`${id}-description`}
                    value={form.description}
                    onChange={(e) => update({ description: e.target.value })}

                    placeholder="Production web server"
                />
            </div>

            <div className="space-y-1.5">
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
                        className="px-3"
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

            <div className="space-y-1.5">
                <Label htmlFor={`${id}-notes`}>Notes</Label>
                <Textarea
                    id={`${id}-notes`}
                    value={form.notes}
                    onChange={(e) => update({ notes: e.target.value })}
                    className="min-h-[96px] resize-none"
                    placeholder="Additional notes…"
                />
            </div>
        </div>
    );
}
