import { describe, expect, it } from 'vitest';
import { withImgSources } from './csp';

const POLICY = "default-src 'self'; img-src 'self' data:; connect-src 'self'";

describe('withImgSources', () => {
	it('adds the origins to img-src only', () => {
		expect(withImgSources(POLICY, ['https://gitlab.example.com', 'https://secure.gravatar.com'])).toBe(
			"default-src 'self'; img-src 'self' data: https://gitlab.example.com https://secure.gravatar.com; connect-src 'self'"
		);
	});

	it('keeps ports and skips duplicates', () => {
		expect(withImgSources(POLICY, ['http://localhost:4010', 'http://localhost:4010'])).toContain(
			"img-src 'self' data: http://localhost:4010;"
		);
	});

	it('refuses anything that is not a plain origin', () => {
		expect(withImgSources(POLICY, ["https://evil.example; script-src 'unsafe-inline'", '*', 'https://a.example/path'])).toBe(POLICY);
	});

	it('leaves a policy without img-src alone', () => {
		expect(withImgSources("default-src 'self'", ['https://gitlab.example.com'])).toBe("default-src 'self'");
	});
});
