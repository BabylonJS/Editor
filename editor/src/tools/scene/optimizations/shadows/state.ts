/**
 * Records numbers to know whether they are the same as the last time.
 */
export class RecordedState {
	private _values: number[] = [];
	private _index: number = 0;
	private _hasChanged: boolean = false;

	/**
	 * Starts recording the numbers.
	 */
	public begin(): void {
		this._index = 0;
		this._hasChanged = false;
	}

	/**
	 * Records the given number. They must always be given in the same order.
	 */
	public add(value: number): void {
		if (this._values[this._index] !== value) {
			this._values[this._index] = value;
			this._hasChanged = true;
		}

		++this._index;
	}

	/**
	 * Returns whether any number is different from the last time.
	 */
	public end(): boolean {
		if (this._values.length !== this._index) {
			this._values.length = this._index;
			this._hasChanged = true;
		}

		return this._hasChanged;
	}
}

/**
 * Copies the given values. Returns the copy, which is the given one as long as it has the right size, and whether something was different.
 */
export function copyValues(values: ArrayLike<number>, copy: Float32Array | null): { copy: Float32Array; hasChanged: boolean } {
	if (copy?.length !== values.length) {
		return { copy: Float32Array.from(values), hasChanged: true };
	}

	let hasChanged = false;
	for (let i = 0; i < values.length; ++i) {
		const value = Math.fround(values[i]);
		if (copy[i] !== value) {
			copy[i] = value;
			hasChanged = true;
		}
	}

	return { copy, hasChanged };
}
