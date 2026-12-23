# Synthetic payment row data benchmark

Payment rows are decoded from an already parsed page once and retain their original edit objects. The old variant runs the earlier row's JSON lookups and day formatting, including hidden header fields. Both produce and check the same visible fields for all rows, with and without privacy. Test cases also cover missing fields and Helsinki midnight across DST (and clock rollback).

Reproduce from the repository root with Kotlin/JVM 2.2.20 and JDK 21, without Android services or any real payments:

```bash
work=$(mktemp -d)
curl -fLsS https://repo.maven.apache.org/maven2/com/vaadin/external/google/android-json/0.0.20131108.vaadin1/android-json-0.0.20131108.vaadin1.jar -o "$work/android-json.jar"
printf '%s  %s\n' dfb7bae2f404cfe0b72b4d23944698cb716b7665171812a0a4d0f5926c0fac79 "$work/android-json.jar" | sha256sum --check
kotlinc -classpath "$work/android-json.jar" -include-runtime -d "$work/bench.jar" \
 android/src/org/familyfinance/app/PaymentRow.kt android/test/PaymentProjectionBench.kt
java -Xms256m -Xmx256m -cp "$work/bench.jar:$work/android-json.jar" org.familyfinance.app.PaymentProjectionBenchKt
```

The test warms up both versions, alternates their timing order, and reports median and p90 of 61 batches of 50 passes through the same 70 rows (14 day groups). The first-page scenario includes projection and fresh day-label cache construction. The steady-state scenario reuses them. It does not time JSON parsing, Android views/drawing, I/O, network, or end-to-end rendering.
