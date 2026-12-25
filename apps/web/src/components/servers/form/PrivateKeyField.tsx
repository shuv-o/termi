'use client';

import { useId, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

const KEY_PLACEHOLDER =
    '-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----';

/** No private key comes near this; it's a wrong file. */
const MAX_KEY_BYTES = 64 * 1024;

/** Private key entry: paste it, or read it from a file into the same box. */
export function PrivateKeyField({
    value,
    onChange,
    stored,
}: {
    value: string;
    onChange: (v: string) => void;
    /** A key is already saved: a blank field keeps it. */
    stored: boolean;
}) {
    const id = useId();
    const fileRef = useRef<HTMLInputElement>(null);
    const [error, setError] = useState('');

    const readFile = async (file: File) => {
        setError('');
        if (file.size > MAX_KEY_BYTES) return setError('That file is too big to be a private key.');
        try {
            onChange(await file.text());
        } catch {
            setError('Could not read that file.');
        }
    };

    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3">
                <Label htmlFor={id}>Private key</Label>
                {/* No `accept`: key files such as id_ed25519 have no extension. */}
                <input
                    ref={fileRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = ''; // so the same file can be picked again
                        if (file) void readFile(file);
                    }}
                />
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => fileRef.current?.click()}
                >
                    <Upload /> Choose file
                </Button>
            </div>
            <Textarea
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                className="min-h-[120px] resize-y font-mono text-xs leading-relaxed"
                placeholder={stored ? 'Saved. Leave blank to keep it.' : KEY_PLACEHOLDER}
            />
            {error && <p className="text-xs text-danger">{error}</p>}
        </div>
    );
}
