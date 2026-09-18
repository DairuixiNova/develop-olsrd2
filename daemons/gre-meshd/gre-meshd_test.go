package main

import "testing"

func TestOlsrd2PIDFromPidofOutput(t *testing.T) {
	for _, test := range []struct {
		output string
		want   string
	}{
		{output: "1234\n", want: "1234"},
		{output: "1234 5678\n", want: "1234"},
		{output: " \n\t", want: ""},
	} {
		if got := firstPID(test.output); got != test.want {
			t.Errorf("pidof output %q: got %q, want %q", test.output, got, test.want)
		}
	}
}

func TestFixedRoutePlanForRole(t *testing.T) {
	tests := []struct {
		role         string
		destinations []string
		present      bool
	}{
		{role: "gw", destinations: []string{"10.0.2.0/24"}, present: true},
		{role: "l2a", destinations: []string{"10.0.2.0/24", "10.0.2.1/32"}, present: true},
		{role: "l2b", destinations: []string{"10.0.2.0/24", "10.0.2.1/32"}, present: true},
		{role: "l3", destinations: []string{"192.168.10.0/24"}, present: true},
	}

	for _, test := range tests {
		plan, ok := fixedRoutePlanForRole(test.role)
		if ok != test.present {
			t.Fatalf("role %s: plan present=%v, want %v", test.role, ok, test.present)
		}
		if !ok {
			continue
		}
		if len(plan.destinations) != len(test.destinations) {
			t.Fatalf("role %s: destinations=%v, want %v", test.role, plan.destinations, test.destinations)
		}
		for i := range test.destinations {
			if plan.destinations[i] != test.destinations[i] {
				t.Fatalf("role %s: destinations=%v, want %v", test.role, plan.destinations, test.destinations)
			}
		}
	}
}

func TestSelectFixedRouteTunnelForL2UsesL3(t *testing.T) {
	plan, ok := fixedRoutePlanForRole("l2b")
	if !ok {
		t.Fatal("missing L2B route plan")
	}
	tunnels := map[string]*tunnelInfo{
		"10.0.2.1": {name: "tgre4", peerOriginator: "10.0.2.1", peerTunIP: "10.254.10.5"},
	}
	active := map[string]neighborInfo{"10.0.2.1": {}}

	if got := selectFixedRouteTunnel(plan, active, tunnels); got != tunnels["10.0.2.1"] {
		t.Fatalf("selected %#v, want L3 tunnel", got)
	}
}

func TestSelectFixedRouteTunnelPrefersL2AThenL2B(t *testing.T) {
	plan, ok := fixedRoutePlanForRole("l3")
	if !ok {
		t.Fatal("missing L3 route plan")
	}
	tunnels := map[string]*tunnelInfo{
		"10.0.0.1": {name: "tgre1", peerOriginator: "10.0.0.1", peerTunIP: "10.254.1.1"},
		"10.0.1.1": {name: "tgre2", peerOriginator: "10.0.1.1", peerTunIP: "10.254.2.1"},
	}
	active := map[string]neighborInfo{
		"10.0.0.1": {},
		"10.0.1.1": {},
	}

	if got := selectFixedRouteTunnel(plan, active, tunnels); got != tunnels["10.0.0.1"] {
		t.Fatalf("selected %#v, want L2A tunnel", got)
	}

	delete(active, "10.0.0.1")
	if got := selectFixedRouteTunnel(plan, active, tunnels); got != tunnels["10.0.1.1"] {
		t.Fatalf("selected %#v, want L2B tunnel", got)
	}

	active["10.0.0.1"] = neighborInfo{}
	delete(tunnels, "10.0.0.1")
	if got := selectFixedRouteTunnel(plan, active, tunnels); got != tunnels["10.0.1.1"] {
		t.Fatalf("selected %#v, want L2B when the active L2A tunnel is missing", got)
	}

	delete(active, "10.0.1.1")
	if got := selectFixedRouteTunnel(plan, active, tunnels); got != nil {
		t.Fatalf("selected %#v, want no tunnel", got)
	}
}

func TestExpectedNativeNeighbors(t *testing.T) {
	tests := []struct {
		role       string
		iface      string
		originator string
		want       bool
	}{
		{"legacy", "eth9", "203.0.113.1", true},
		{"gw", "eth0", "10.0.0.1", true},
		{"gw", "eth0", "10.0.1.1", true},
		{"gw", "eth1", "10.0.0.1", false},
		{"l2a", "eth1", "192.168.10.1", true},
		{"l2a", "eth1", "10.0.1.1", true},
		{"l2a", "eth1", "192.168.10.145", false},
		{"l2a", "eth0", "10.0.2.1", true},
		{"l2a", "eth2", "10.0.2.1", false},
		{"l2b", "eth1", "192.168.10.1", true},
		{"l2b", "eth1", "10.0.0.1", true},
		{"l2b", "eth1", "192.168.10.193", false},
		{"l2b", "eth0", "10.0.2.1", true},
		{"l2b", "eth1", "10.0.2.1", false},
		{"l3", "eth1", "10.0.0.1", true},
		{"l3", "eth2", "10.0.1.1", true},
		{"l3", "eth0", "10.0.1.1", false},
	}

	for _, test := range tests {
		if got := isExpectedNativeNeighbor(test.role, test.iface, test.originator); got != test.want {
			t.Errorf("%s %s -> %s: got %v, want %v", test.role, test.iface, test.originator, got, test.want)
		}
	}
}

func TestFilterNeighborsKeepsL2SiblingOriginator(t *testing.T) {
	previousRole := topologyRole
	topologyRole = "l2a"
	t.Cleanup(func() { topologyRole = previousRole })

	active := filterNeighbors(map[string]interface{}{
		"link": []interface{}{
			map[string]interface{}{
				"link_status":         "symmetric",
				"if":                  "eth1",
				"link_bindto":         "192.168.10.145",
				"neighbor_originator": "10.0.1.1",
			},
		},
	})

	got, ok := active["10.0.1.1"]
	if !ok {
		t.Fatalf("L2A discarded L2B symmetric native neighbor: %#v", active)
	}
	if got.iface != "eth1" || got.linkBindto != "192.168.10.145" {
		t.Fatalf("L2A neighbor = %#v, want eth1/192.168.10.145", got)
	}
}

func TestFilterNeighborsDropsUnexpectedFixedTopologyEdge(t *testing.T) {
	previousRole := topologyRole
	topologyRole = "l3"
	t.Cleanup(func() { topologyRole = previousRole })

	links := []interface{}{
		map[string]interface{}{"link_status": "symmetric", "if": "eth1", "link_bindto": "10.0.0.1", "neighbor_originator": "10.0.0.1"},
		map[string]interface{}{"link_status": "symmetric", "if": "eth2", "link_bindto": "10.0.1.1", "neighbor_originator": "10.0.1.1"},
		map[string]interface{}{"link_status": "symmetric", "if": "eth0", "link_bindto": "192.168.10.145", "neighbor_originator": "10.0.1.1"},
	}
	active := filterNeighbors(map[string]interface{}{"link": links})
	if len(active) != 2 {
		t.Fatalf("active neighbor count=%d, want 2: %#v", len(active), active)
	}
	if active["10.0.0.1"].iface != "eth1" {
		t.Fatalf("L2A neighbor mapped to %q, want eth1", active["10.0.0.1"].iface)
	}
	if active["10.0.1.1"].iface != "eth2" {
		t.Fatalf("L2B neighbor mapped to %q, want eth2", active["10.0.1.1"].iface)
	}
}

func TestClearBlockedOriginatorsAllowsRetryAfterCooldown(t *testing.T) {
	blocked := map[string]bool{
		"10.0.0.1": true,
		"10.0.1.1": true,
	}
	clearBlockedOriginators(blocked)
	if len(blocked) != 0 {
		t.Fatalf("blocked originators retained after cooldown: %#v", blocked)
	}
}
