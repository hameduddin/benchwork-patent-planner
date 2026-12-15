# Contributing

Thank you for helping. Corrections to fees and deadlines are especially welcome.

## Report a wrong or outdated fee

Open an issue with the patent office, the fee or deadline, the correct figure, the date it took effect, and **a link to the official source**. Reports without an official source can't be used.

Please don't include confidential details about real applications or clients. Issues are public.

## Change the data or code

1. Make your change. Fees are in `public/data/fees/`, renewals in `public/data/renewals/`, and shared rules in `public/data/tables/`. Amounts are in the smallest unit of the currency: `88000` means 880.00.
2. Update the source link, citation and date beside any figure you change.
3. Run `npm run validate` (or `npm test` and `npm run check`).
4. Open a pull request that says what changed and links the official source.

The tests compare against saved results in `test/goldens/`. If you correct a fee they cover, some will fail. Say so in the pull request rather than editing the saved results, so the difference can be reviewed.

The version at benchwork.ca is maintained separately and accepted changes are carried over to it.

## Licence of contributions

Unless you say otherwise, anything you submit is licensed under the [Apache License 2.0](LICENSE), as its section 5 provides. Only submit work you have the right to share.
