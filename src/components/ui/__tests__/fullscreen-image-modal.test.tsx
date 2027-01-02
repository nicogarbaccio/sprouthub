import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import FullscreenImageModal from '../fullscreen-image-modal';
import { imageCreditSchema } from '@/data/catalog/schema';
import { getImageCredit } from '@/utils/plants/images';

const credit = {
    author: 'Jane Doe',
    sourceUrl: 'https://example.com/photo',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
};
const blank = { author: '', sourceUrl: '', license: '', licenseUrl: '' };
const props = { isOpen: true, onClose: vi.fn(), imageSrc: 'https://example.com/a.jpg', imageAlt: 'Monstera' };

describe('photo credit caption', () => {
    it('links the author and license', () => {
        render(<FullscreenImageModal {...props} imageCredit={credit} />);
        expect(screen.getByTestId('image-credit')).toHaveTextContent('Photo: Jane Doe · CC BY 4.0');
        expect(screen.getByRole('link', { name: 'Jane Doe' })).toHaveAttribute('href', credit.sourceUrl);
        expect(screen.getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute('href', credit.licenseUrl);
    });

    it('shows plain text when only the author is known', () => {
        render(<FullscreenImageModal {...props} imageCredit={{ ...blank, author: 'Jane Doe' }} />);
        expect(screen.getByTestId('image-credit')).toHaveTextContent(/^Photo: Jane Doe$/);
        expect(screen.queryByRole('link')).not.toBeInTheDocument();
    });

    it('is absent without a credit', () => {
        render(<FullscreenImageModal {...props} />);
        expect(screen.queryByTestId('image-credit')).not.toBeInTheDocument();
    });

    it.each(['', '   '])('is absent when the author is blank (%j)', (author) => {
        render(<FullscreenImageModal {...props} imageCredit={{ ...blank, author }} />);
        expect(screen.queryByTestId('image-credit')).not.toBeInTheDocument();
        expect(screen.queryByText(/Photo:/)).not.toBeInTheDocument();
    });

    it('is removed when the photo fails and the fallback shows instead', () => {
        render(<FullscreenImageModal {...props} imageCredit={credit} />);
        fireEvent.error(screen.getByAltText('Monstera'));
        expect(screen.queryByTestId('image-credit')).not.toBeInTheDocument();
    });
});

describe('getImageCredit', () => {
    const catalog = [{ image: 'https://example.com/a.jpg', imageCredit: credit }, { image: 'https://example.com/b.jpg' }, { image: 'https://example.com/c.jpg', imageCredit: blank }];

    it('credits only the exact catalog photo', () => {
        expect(getImageCredit('https://example.com/a.jpg', catalog)).toEqual(credit);
        expect(getImageCredit('https://example.com/b.jpg', catalog)).toBeUndefined();
        expect(getImageCredit('https://example.com/my-upload.jpg', catalog)).toBeUndefined();
        expect(getImageCredit('https://example.com/c.jpg', catalog)).toBeUndefined();
        expect(getImageCredit(undefined, catalog)).toBeUndefined();
    });
});

describe('imageCreditSchema', () => {
    it('allows blanks, but not details without an author', () => {
        expect(imageCreditSchema.safeParse(blank).success).toBe(true);
        expect(imageCreditSchema.safeParse({ ...blank, author: 'Jane Doe' }).success).toBe(true);
        expect(imageCreditSchema.safeParse({ ...credit, author: '' }).success).toBe(false);
    });

    it('rejects non-web links and a license link without a name', () => {
        expect(imageCreditSchema.safeParse(credit).success).toBe(true);
        expect(imageCreditSchema.safeParse({ author: 'A', sourceUrl: 'javascript:alert(1)' }).success).toBe(false);
        expect(imageCreditSchema.safeParse({ author: 'A', licenseUrl: credit.licenseUrl }).success).toBe(false);
    });
});
