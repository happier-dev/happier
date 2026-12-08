//go:build !darwin && !windows

package main

import "fmt"

func readNativeVitals(extras bool) (vitalsNativeSample, error) {
	return vitalsNativeSample{}, fmt.Errorf("vitals-sample is available on macOS and Windows only")
}

func readNativeVitalsVolumes() ([]vitalsVolume, error) {
	return nil, fmt.Errorf("native volume enumeration is available on macOS and Windows only")
}

func readNativeVitalsPower(bool) (*vitalsPower, *vitalsBattery) { return nil, nil }
